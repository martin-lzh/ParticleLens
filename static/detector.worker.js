const RUNTIME_CACHE = "particlelens-runtime-v0.2.3";
const RUNTIME_API_VERSION = 2;

let pyodide = null;
let readyPromise = null;
let processingQueue = Promise.resolve();

function sendProgress(message) {
  self.postMessage({ type: "progress", ...message });
}

async function digestHex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

function contentType(file) {
  if (file.endsWith(".mjs") || file.endsWith(".js")) return "text/javascript";
  if (file.endsWith(".json")) return "application/json";
  if (file.endsWith(".wasm")) return "application/wasm";
  if (file.endsWith(".py")) return "text/x-python";
  return "application/octet-stream";
}

async function readAndVerify(response, asset, completedBytes, totalBytes) {
  if (!response.body) {
    const buffer = await response.arrayBuffer();
    sendProgress({
      phase: "download",
      file: asset.file,
      loadedBytes: completedBytes + buffer.byteLength,
      totalBytes,
    });
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let assetBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    assetBytes += value.byteLength;
    sendProgress({
      phase: "download",
      file: asset.file,
      loadedBytes: completedBytes + assetBytes,
      totalBytes,
    });
  }
  const combined = new Uint8Array(assetBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined.buffer;
}

async function prefetchRuntime(baseUrl) {
  const cache = await caches.open(RUNTIME_CACHE);
  const manifestUrl = new URL("runtime-manifest.json", baseUrl);
  let manifestResponse;
  try {
    manifestResponse = await fetch(manifestUrl, { cache: "no-store" });
  } catch (error) {
    manifestResponse = await cache.match(manifestUrl);
    if (!manifestResponse) throw error;
  }
  if (!manifestResponse.ok) {
    throw new Error(`Runtime manifest failed to load (HTTP ${manifestResponse.status}).`);
  }
  const manifest = await manifestResponse.clone().json();
  if (manifest.runtimeApiVersion !== RUNTIME_API_VERSION) {
    throw new Error(
      `Runtime API mismatch (expected ${RUNTIME_API_VERSION}, received ${manifest.runtimeApiVersion ?? "unknown"}).`,
    );
  }
  let completedBytes = 0;

  for (const asset of manifest.assets) {
    const canonicalUrl = new URL(asset.file, baseUrl);
    const url = new URL(canonicalUrl);
    url.searchParams.set("sha256", asset.sha256);
    let response = await cache.match(url);
    let buffer;
    if (response) {
      buffer = await response.arrayBuffer();
      sendProgress({
        phase: "download",
        file: asset.file,
        loadedBytes: completedBytes + buffer.byteLength,
        totalBytes: manifest.totalBytes,
        cached: true,
      });
    } else {
      response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error(`${asset.file} failed to load (HTTP ${response.status}).`);
      buffer = await readAndVerify(response, asset, completedBytes, manifest.totalBytes);
    }

    if (buffer.byteLength !== asset.size || (await digestHex(buffer)) !== asset.sha256) {
      await cache.delete(url);
      throw new Error(`Integrity verification failed for ${asset.file}.`);
    }
    if (!(await cache.match(url))) {
      await cache.put(
        url,
        new Response(buffer, {
          headers: {
            "Content-Type": contentType(asset.file),
            "Content-Length": String(buffer.byteLength),
          },
        }),
      );
    }
    completedBytes += asset.size;
  }
  // Keep the previous offline manifest until every new asset has verified.
  await cache.put(manifestUrl, manifestResponse);
  return manifest;
}

async function cachedText(url) {
  const cache = await caches.open(RUNTIME_CACHE);
  const response = await cache.match(url);
  if (!response) throw new Error(`Verified runtime asset is missing from cache: ${url}`);
  return response.text();
}

async function installCacheFirstFetch(baseUrl, manifest) {
  const cache = await caches.open(RUNTIME_CACHE);
  const verifiedAssets = new Map(
    manifest.assets.map((asset) => [
      new URL(asset.file, baseUrl).href,
      runtimeAssetUrl(baseUrl, manifest, asset.file),
    ]),
  );
  const networkFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.method === "GET") {
      const cached = await cache.match(verifiedAssets.get(request.url) || request);
      if (cached) return cached;
    }
    return networkFetch(request);
  };
}

function runtimeAssetUrl(baseUrl, manifest, file) {
  const asset = manifest.assets.find((candidate) => candidate.file === file);
  if (!asset) throw new Error(`Runtime manifest is missing ${file}.`);
  const url = new URL(file, baseUrl);
  url.searchParams.set("sha256", asset.sha256);
  return url;
}

async function importCachedPyodide(baseUrl, manifest) {
  const moduleSource = await cachedText(runtimeAssetUrl(baseUrl, manifest, "pyodide.mjs"));
  const moduleUrl = URL.createObjectURL(new Blob([moduleSource], { type: "text/javascript" }));
  try {
    return await import(/* @vite-ignore */ moduleUrl);
  } finally {
    URL.revokeObjectURL(moduleUrl);
  }
}

async function preloadCachedPyodideModule(baseUrl, manifest) {
  const asmSource = await cachedText(runtimeAssetUrl(baseUrl, manifest, "pyodide.asm.js"));
  globalThis._createPyodideModule = new Function(
    `${asmSource}\nreturn _createPyodideModule;`,
  )();
}

async function initialize(baseUrl) {
  const manifest = await prefetchRuntime(baseUrl);
  await installCacheFirstFetch(baseUrl, manifest);

  sendProgress({ phase: "initialize-python" });
  await preloadCachedPyodideModule(baseUrl, manifest);
  const pyodideModule = await importCachedPyodide(baseUrl, manifest);
  pyodide = await pyodideModule.loadPyodide({ indexURL: baseUrl });

  sendProgress({ phase: "initialize-opencv" });
  await pyodide.loadPackage(["numpy", "opencv-python"]);

  sendProgress({ phase: "initialize-detector" });
  const coreResponse = await fetch(
    runtimeAssetUrl(baseUrl, manifest, "particle_detection_core.py"),
  );
  if (!coreResponse.ok) throw new Error("The shared detector module could not be loaded.");
  pyodide.FS.mkdirTree("/home/pyodide");
  pyodide.FS.writeFile("/home/pyodide/particle_detection_core.py", await coreResponse.text(), {
    encoding: "utf8",
  });
  pyodide.runPython(`
import sys
if "/home/pyodide" not in sys.path:
    sys.path.insert(0, "/home/pyodide")
import particle_detection_core
`);
  sendProgress({ phase: "ready" });
  return {
    pyodideVersion: pyodide.version,
    opencvVersion: pyodide.runPython("particle_detection_core.cv2.__version__"),
  };
}

async function analyze(imageBytes, options) {
  await readyPromise;
  const inputPath = "/tmp/particlelens-input";
  pyodide.FS.writeFile(inputPath, new Uint8Array(imageBytes));
  pyodide.globals.set("particlelens_options_json", JSON.stringify(options));
  try {
    const resultJson = pyodide.runPython(`
import json
from pathlib import Path
from particle_detection_core import analyze_image_bytes

json.dumps(
    analyze_image_bytes(
        Path("${inputPath}").read_bytes(),
        json.loads(particlelens_options_json),
    ),
    separators=(",", ":"),
)
`);
    return JSON.parse(resultJson);
  } finally {
    pyodide.globals.delete("particlelens_options_json");
    try {
      pyodide.FS.unlink(inputPath);
    } catch {
      // The file may not exist when decoding fails early.
    }
  }
}

async function render(imageBytes, options) {
  await readyPromise;
  const inputPath = "/tmp/particlelens-render-input";
  const outputPath = "/tmp/particlelens-render-output.png";
  pyodide.FS.writeFile(inputPath, new Uint8Array(imageBytes));
  pyodide.globals.set("particlelens_options_json", JSON.stringify(options));
  try {
    pyodide.runPython(`
import json
from pathlib import Path
from particle_detection_core import render_image_bytes

Path("${outputPath}").write_bytes(
    render_image_bytes(
        Path("${inputPath}").read_bytes(),
        json.loads(particlelens_options_json),
    )
)
`);
    const output = pyodide.FS.readFile(outputPath);
    return output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength);
  } finally {
    pyodide.globals.delete("particlelens_options_json");
    for (const path of [inputPath, outputPath]) {
      try {
        pyodide.FS.unlink(path);
      } catch {
        // The file may not exist when decoding or rendering fails.
      }
    }
  }
}

self.addEventListener("message", (event) => {
  const message = event.data;
  if (message.type === "initialize") {
    if (!readyPromise) readyPromise = initialize(message.runtimeBaseUrl);
    readyPromise
      .then((result) => self.postMessage({ id: message.id, type: "ready", result }))
      .catch((error) => self.postMessage({ id: message.id, type: "error", error: error.message }));
    return;
  }

  if (message.type === "analyze") {
    processingQueue = processingQueue
      .then(() => analyze(message.imageBytes, message.options))
      .then((result) => self.postMessage({ id: message.id, type: "result", result }))
      .catch((error) => self.postMessage({ id: message.id, type: "error", error: error.message }));
    return;
  }

  if (message.type === "render") {
    processingQueue = processingQueue
      .then(() => render(message.imageBytes, message.options))
      .then((result) => {
        self.postMessage({ id: message.id, type: "result", result }, [result]);
      })
      .catch((error) => self.postMessage({ id: message.id, type: "error", error: error.message }));
  }
});
