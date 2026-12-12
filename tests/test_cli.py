from __future__ import annotations

import sys
from pathlib import Path

import cv2
import numpy as np
import pandas as pd
import pytest

import analyze_particles as cli


def write_sample(path: Path, *, empty: bool = False) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    image = np.full((240, 320), 232, dtype=np.uint8)
    if not empty:
        cv2.circle(image, (120, 120), 30, 100, -1, lineType=cv2.LINE_AA)
    path.write_bytes(cv2.imencode(path.suffix, image)[1].tobytes())
    return path


def run_cli(monkeypatch, out_dir: Path, *images: Path) -> None:
    args = ["analyze_particles.py", *map(str, images), "--out", str(out_dir)]
    args.extend(["--scale-px", "100", "--contrast", "none", "--sensitivity", "0.7"])
    monkeypatch.setattr(sys, "argv", args)
    cli.main()


@pytest.mark.parametrize(
    "names",
    [
        ["a/sample.png", "b/sample.png"],
        ["sample.png", "sample.jpg"],
        ["a/Sample.png", "b/sample.png"],
        ["all.png"],
    ],
)
def test_collisions_fail_before_any_output(tmp_path, monkeypatch, capsys, names) -> None:
    paths = [write_sample(tmp_path / name) for name in names]
    output = tmp_path / "out"
    with pytest.raises(SystemExit) as exc:
        run_cli(monkeypatch, output, *paths)
    assert exc.value.code != 0
    assert "Output collision" in capsys.readouterr().err
    assert not output.exists()


def test_output_cannot_overwrite_an_input(tmp_path, monkeypatch) -> None:
    sample = write_sample(tmp_path / "sample.png")
    other = write_sample(tmp_path / "sample_annotated.png", empty=True)
    original = other.read_bytes()
    with pytest.raises(SystemExit):
        run_cli(monkeypatch, tmp_path, sample, other)
    assert other.read_bytes() == original
    assert set(tmp_path.iterdir()) == {sample, other}


@pytest.mark.parametrize("flag", ["--scale-px", "--scale-um"])
@pytest.mark.parametrize("value", ["0", "-1", "inf", "nan"])
def test_invalid_calibration_rejected(flag, value) -> None:
    with pytest.raises(SystemExit):
        cli.build_parser().parse_args(["sample.png", flag, value])


@pytest.mark.parametrize("all_empty", [False, True])
def test_empty_images_have_headers_zero_count_and_no_statistics(
    tmp_path, monkeypatch, capsys, all_empty
) -> None:
    output = tmp_path / "out"
    blank = write_sample(tmp_path / "b.png", empty=True)
    images = (
        [blank]
        if all_empty
        else [write_sample(tmp_path / "a.png"), blank, write_sample(tmp_path / "c.png")]
    )
    run_cli(monkeypatch, output, *images)

    summary = pd.read_csv(output / "summary.csv").set_index("image")
    assert summary["count"].to_dict() == {p.name: int(p != blank) for p in images}
    assert summary.loc["b.png"].drop("count").isna().all()
    combined = pd.read_csv(output / "all_particles.csv")
    assert combined["image"].tolist() == [p.name for p in images if p != blank]
    particles = pd.read_csv(output / "b_particles.csv")
    assert particles.empty
    assert list(particles.columns) == list(combined.columns) == cli.PARTICLE_COLUMNS
    for name in ["b_histogram.png", "b_annotated.png"]:
        assert (output / name).read_bytes().startswith(b"\x89PNG")
    assert "manual calibration=0.5 microns/px" in capsys.readouterr().out


def test_failed_decode_leaves_previous_batch_intact(tmp_path, monkeypatch, capsys) -> None:
    output = tmp_path / "out"
    sample = write_sample(tmp_path / "sample.png")
    run_cli(monkeypatch, output, sample)
    previous = {f.name: f.read_bytes() for f in output.iterdir()}
    write_sample(sample, empty=True)
    broken = tmp_path / "z.png"
    broken.write_bytes(b"not an image")
    with pytest.raises(SystemExit):
        run_cli(monkeypatch, output, sample, broken)
    assert "Could not read image" in capsys.readouterr().err
    assert {f.name: f.read_bytes() for f in output.iterdir()} == previous


def test_missing_calibration_reports_the_image_and_stops_batch(
    tmp_path, monkeypatch, capsys
) -> None:
    output = tmp_path / "out"
    blank = write_sample(tmp_path / "uncalibrated.png", empty=True)
    monkeypatch.setattr(sys, "argv", ["analyze_particles.py", str(blank), "--out", str(output)])
    with pytest.raises(SystemExit) as exc:
        cli.main()
    assert exc.value.code != 0
    assert "uncalibrated.png: Scale bar" in capsys.readouterr().err
    assert not list(output.iterdir())


def test_publish_error_restores_existing_outputs(tmp_path, monkeypatch) -> None:
    staging = tmp_path / "staging"
    staging.mkdir()
    for name in ["summary.csv", "all_particles.csv"]:
        (tmp_path / name).write_bytes(b"previous")
        (staging / name).write_bytes(b"replacement")
    replace = Path.replace
    writes = 0

    def fail_second_write(source, target):
        nonlocal writes
        if source.parent == staging:
            writes += 1
            if writes == 2:
                raise PermissionError("locked")
        return replace(source, target)

    monkeypatch.setattr(Path, "replace", fail_second_write)
    with pytest.raises(PermissionError, match="locked"):
        cli.publish_batch(staging, tmp_path)
    for name in ["summary.csv", "all_particles.csv"]:
        assert (tmp_path / name).read_bytes() == b"previous"
