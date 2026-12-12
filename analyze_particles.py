from __future__ import annotations

import argparse
import glob
import math
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory

import cv2
import numpy as np
import pandas as pd
from matplotlib.figure import Figure

from particle_detection_core import (
    Circle,
    circle_rect_visible_fraction,
    detect_particles,
    detect_scale_bar,
)

PARTICLE_COLUMNS = [
    "image",
    "particle_id",
    "x_px",
    "y_px",
    "radius_px",
    "diameter_px",
    "radius_microns",
    "diameter_microns",
    "visible_fraction",
    "included_in_distribution",
    "edge_score",
    "microns_per_px",
]


def read_image(path: Path) -> np.ndarray:
    image = cv2.imdecode(np.fromfile(str(path), dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError(f"Could not read image: {path}")
    return image


def annotate_image(
    image: np.ndarray,
    circles: list[Circle],
    microns_per_px: float,
    scale_bar_bbox: tuple[int, int, int, int] | None,
    label_limit: int,
) -> np.ndarray:
    annotated = image.copy()
    circles_for_labels = sorted(circles, key=lambda c: c.r, reverse=True)
    label_set = {id(c) for c in circles_for_labels[:label_limit]}

    for circle in circles:
        center = (int(round(circle.x)), int(round(circle.y)))
        radius = int(round(circle.r))
        cv2.circle(annotated, center, radius, (0, 255, 255), 2, lineType=cv2.LINE_AA)
        cv2.circle(annotated, center, 2, (0, 0, 255), -1, lineType=cv2.LINE_AA)
        if id(circle) in label_set:
            diameter_um = circle.diameter_px * microns_per_px
            cv2.line(
                annotated,
                (int(round(circle.x - circle.r)), center[1]),
                (int(round(circle.x + circle.r)), center[1]),
                (0, 0, 255),
                1,
                lineType=cv2.LINE_AA,
            )
            text = f"{diameter_um:.1f} microns"
            cv2.putText(
                annotated,
                text,
                (center[0] + 5, max(18, center[1] - radius - 6)),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.46,
                (0, 0, 255),
                1,
                cv2.LINE_AA,
            )

    if scale_bar_bbox is not None:
        x, y, w, h = scale_bar_bbox
        cv2.rectangle(annotated, (x, y), (x + w, y + h), (255, 0, 0), 2)
    return annotated


def write_histogram(diameters: np.ndarray, output_path: Path) -> None:
    fig = Figure(figsize=(7.5, 4.5), dpi=160)
    ax = fig.subplots()
    if diameters.size:
        ax.hist(diameters, bins="fd", color="#377eb8", edgecolor="white")
    else:
        ax.text(0.5, 0.5, "No particles with visible_fraction >= 0.5", ha="center", va="center")
    ax.set_xlabel("Particle diameter (microns)")
    ax.set_ylabel("Count")
    ax.set_title("Particle size distribution")
    ax.grid(axis="y", alpha=0.25)
    fig.tight_layout()
    fig.savefig(output_path)


def output_names(path: Path) -> tuple[str, str, str]:
    stem = path.stem
    return f"{stem}_annotated.png", f"{stem}_particles.csv", f"{stem}_histogram.png"


def analyze_one(
    path: Path,
    out_dir: Path,
    scale_um: float,
    scale_px: float | None,
    scale_threshold: int,
    min_diameter_um: float,
    max_diameter_um: float,
    sensitivity: float,
    contrast: str,
    edge_threshold_low: int,
    edge_threshold_high: int,
    minimum_edge_support: float,
    circle_fit_tolerance: float,
    minimum_contour_coverage: float,
    label_limit: int,
) -> pd.DataFrame:
    image = read_image(path)
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)

    if scale_px is None:
        try:
            microns_per_px, scale_bar_bbox = detect_scale_bar(gray, scale_um, scale_threshold)
        except RuntimeError as error:
            raise RuntimeError(f"{path}: {error}") from error
    else:
        microns_per_px = scale_um / scale_px
        scale_bar_bbox = None

    circles = detect_particles(
        gray,
        microns_per_px,
        scale_bar_bbox,
        min_diameter_um,
        max_diameter_um,
        sensitivity,
        contrast,
        edge_threshold_low=edge_threshold_low,
        edge_threshold_high=edge_threshold_high,
        minimum_edge_score=minimum_edge_support,
        circle_fit_tolerance=circle_fit_tolerance,
        minimum_contour_coverage=minimum_contour_coverage,
    )
    rows = []
    for idx, circle in enumerate(sorted(circles, key=lambda c: (c.y, c.x)), start=1):
        visible_fraction = circle_rect_visible_fraction(circle, gray.shape)
        rows.append(
            (
                path.name,
                idx,
                circle.x,
                circle.y,
                circle.r,
                circle.diameter_px,
                circle.r * microns_per_px,
                circle.diameter_px * microns_per_px,
                visible_fraction,
                visible_fraction >= 0.5,
                circle.score,
                microns_per_px,
            )
        )

    df = pd.DataFrame(rows, columns=PARTICLE_COLUMNS)
    annotation_name, particles_name, histogram_name = output_names(path)
    annotated = annotate_image(image, circles, microns_per_px, scale_bar_bbox, label_limit)
    cv2.imencode(".png", annotated)[1].tofile(str(out_dir / annotation_name))
    df.to_csv(out_dir / particles_name, index=False)
    distribution = df.loc[df["included_in_distribution"], "diameter_microns"]
    write_histogram(distribution.to_numpy(), out_dir / histogram_name)
    source = "automatic" if scale_px is None else "manual"
    stats = (
        f", median={distribution.median():.2f} microns, mean={distribution.mean():.2f} microns"
        if not distribution.empty
        else ""
    )
    print(
        f"{path.name}: {len(distribution)}/{len(df)} particles in main distribution{stats}, "
        f"{source} calibration={microns_per_px:.8g} microns/px"
    )
    return df


def expand_inputs(patterns: list[str]) -> list[Path]:
    paths: list[Path] = []
    for pattern in patterns:
        matches = glob.glob(pattern)
        if matches:
            paths.extend(Path(match) for match in matches)
        else:
            paths.append(Path(pattern))
    unique = sorted({path.resolve() for path in paths})
    missing = [path for path in unique if not path.exists()]
    if missing:
        raise FileNotFoundError("Missing input files: " + ", ".join(map(str, missing)))
    return unique


def check_output_names(paths: list[Path], out_dir: Path) -> None:
    # Keep names portable when moving batches between case-sensitive and Windows filesystems.
    owners = {path.name.casefold(): str(path) for path in paths if path.parent == out_dir}

    def reserve(name: str, owner: str) -> None:
        key = name.casefold()
        if key in owners:
            raise ValueError(f"Output collision for {name}: {owners[key]} and {owner}")
        owners[key] = owner

    reserve("all_particles.csv", "combined export")
    reserve("summary.csv", "summary export")
    for path in paths:
        for name in output_names(path):
            reserve(name, str(path))


def positive_length(text: str) -> float:
    value = float(text)
    if not math.isfinite(value) or value <= 0:
        raise argparse.ArgumentTypeError("length must be finite and positive")
    return value


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Detect circular particles, calibrate from the lower-right scale bar, and export annotations/statistics."
    )
    parser.add_argument("images", nargs="+", help="Image path(s) or glob pattern(s).")
    parser.add_argument("--out", default="output", help="Output directory.")
    parser.add_argument(
        "--scale-um", type=positive_length, default=50.0, help="Scale bar length in microns."
    )
    parser.add_argument(
        "--scale-threshold",
        type=int,
        default=120,
        help="Dark-pixel threshold used for automatic scale-bar detection.",
    )
    parser.add_argument(
        "--scale-px",
        type=positive_length,
        default=None,
        help="Known scale-bar length in pixels. If omitted, it is detected automatically.",
    )
    parser.add_argument("--min-diameter-um", type=float, default=2.0)
    parser.add_argument("--max-diameter-um", type=float, default=95.0)
    parser.add_argument(
        "--sensitivity",
        type=float,
        default=0.88,
        help="ALT Hough circle threshold from 0.01 to 0.98. Lower detects more circles; higher reduces false positives.",
    )
    parser.add_argument(
        "--contrast",
        choices=["clahe", "background", "none"],
        default="clahe",
        help="Contrast preprocessing before circle detection.",
    )
    parser.add_argument(
        "--edge-threshold-low",
        type=int,
        default=50,
        help="Lower Canny edge threshold from 0 to 254.",
    )
    parser.add_argument(
        "--edge-threshold-high",
        type=int,
        default=140,
        help="Upper Canny edge threshold from 1 to 255; must exceed the lower threshold.",
    )
    parser.add_argument(
        "--minimum-edge-support",
        type=float,
        default=0.10,
        help="Minimum fraction of a fitted circumference supported by edge pixels.",
    )
    parser.add_argument(
        "--circle-fit-tolerance",
        type=float,
        default=0.08,
        help="Maximum normalized radial error accepted for contour-fitted circles.",
    )
    parser.add_argument(
        "--minimum-contour-coverage",
        type=float,
        default=0.30,
        help="Minimum fraction of a circumference represented by a fitted contour.",
    )
    parser.add_argument(
        "--label-limit",
        type=int,
        default=80,
        help="Maximum number of largest particles to label with diameter text.",
    )
    return parser


def analyze_batch(args: argparse.Namespace, paths: list[Path], out_dir: Path) -> None:
    all_frames = []
    for image_path in paths:
        df = analyze_one(
            image_path,
            out_dir,
            args.scale_um,
            args.scale_px,
            args.scale_threshold,
            args.min_diameter_um,
            args.max_diameter_um,
            args.sensitivity,
            args.contrast,
            args.edge_threshold_low,
            args.edge_threshold_high,
            args.minimum_edge_support,
            args.circle_fit_tolerance,
            args.minimum_contour_coverage,
            args.label_limit,
        )
        all_frames.append(df)

    populated = [frame for frame in all_frames if not frame.empty]
    combined = pd.concat(populated, ignore_index=True) if populated else all_frames[0]
    combined.to_csv(out_dir / "all_particles.csv", index=False)
    summary = (
        combined.loc[combined["included_in_distribution"]]
        .groupby("image")["diameter_microns"]
        .agg(["count", "mean", "median", "std", "min", "max"])
        .reindex(sorted(path.name for path in paths))
        .reset_index()
    )
    summary["count"] = summary["count"].fillna(0).astype(int)
    summary.to_csv(out_dir / "summary.csv", index=False)


def publish_batch(staging: Path, out_dir: Path) -> None:
    # Restore earlier files if a later destination is locked or cannot be replaced.
    files = list(staging.iterdir())
    backup = staging / "previous"
    backup.mkdir()
    with ExitStack() as rollback:
        for file in files:
            destination = out_dir / file.name
            if destination.is_file() or destination.is_symlink():
                previous = destination.replace(backup / file.name)
                rollback.callback(previous.replace, destination)
            file.replace(destination)
            rollback.callback(destination.unlink)
        rollback.pop_all()


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    out_dir = Path(args.out).resolve()
    try:
        paths = expand_inputs(args.images)
        check_output_names(paths, out_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=out_dir, prefix=".particlelens-") as staging:
            analyze_batch(args, paths, Path(staging))
            publish_batch(Path(staging), out_dir)
    except (OSError, ValueError, RuntimeError, cv2.error) as error:
        parser.error(str(error))
    print(f"Wrote outputs to {out_dir}")


if __name__ == "__main__":
    main()
