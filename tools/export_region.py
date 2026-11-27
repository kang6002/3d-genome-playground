"""Export a real Micro-C/Hi-C region + CTCF motif sites to JSON for the browser playground.

Downloads (once, cached in tools/data/) the HFF Micro-C example data and CTCF sites that
cooltools provides, cuts out one region, bins it to the playground's resolution, and
writes data/<dataset>_<region>.json plus a manifest data/index.json, which index.html reads
to offer the exported regions for side-by-side comparison.

Usage (from the project folder):
    tools/.venv/bin/python -I tools/export_region.py
    tools/.venv/bin/python -I tools/export_region.py --region chr17:41,400,000-42,400,000

Data sources (all public):
  * Micro-C, HFF cells, hg38: Krietenstein et al. 2020, Mol Cell (cooltools dataset "HFF_MicroC";
    only chr2 and chr17 are included).
  * CTCF motifs in HFF CTCF ChIP-seq peaks: ENCODE ENCSR000DWQ, motif MA0139 (JASPAR) scanned with
    gimmemotifs (cooltools dataset "HFF_CTCF_binding"). Strand "+" = forward motif (▶).

The file has 1, 10, 100 and 1000 kb resolutions. For 5 kb bins we take the balanced 1 kb matrix
and average 5×5 blocks (ignoring masked bins). This is close to, but not identical to, balancing
at 5 kb directly.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import cooler
import cooltools
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "tools" / "data"


def parse_region(text: str) -> tuple[str, int, int]:
    m = re.fullmatch(r"(\w+):([\d,]+)-([\d,]+)", text.strip())
    if not m:
        raise SystemExit(f"region must look like chr2:19,200,000-20,200,000, got {text!r}")
    chrom, start, end = m.group(1), int(m.group(2).replace(",", "")), int(m.group(3).replace(",", ""))
    if end <= start:
        raise SystemExit("region end must be after start")
    return chrom, start, end


def binned_matrix(mcool: str, chrom: str, start: int, end: int, binsize: int) -> np.ndarray:
    """Balanced contact matrix of the region at `binsize`, from the finest resolution that
    divides it. Masked (unbalanceable) bins become NaN."""
    resolutions = sorted(int(p.rsplit("/", 1)[1]) for p in cooler.fileops.list_coolers(mcool))
    usable = [r for r in resolutions if binsize % r == 0]
    if not usable:
        raise SystemExit(f"no resolution in {resolutions} divides {binsize}")
    res = usable[0]
    if (end - start) % binsize or start % res:
        raise SystemExit(f"region must start on a multiple of {res} bp and span a multiple of {binsize} bp")
    clr = cooler.Cooler(f"{mcool}::resolutions/{res}")
    m = clr.matrix(balance=True).fetch(f"{chrom}:{start}-{end}")
    k = binsize // res
    n = (end - start) // binsize
    with np.errstate(invalid="ignore"):
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", category=RuntimeWarning)   # all-NaN blocks → NaN, that's fine
            out = np.nanmean(m.reshape(n, k, n, k), axis=(1, 3))
    print(f"  {chrom}:{start:,}-{end:,}: {n}×{n} bins of {binsize // 1000} kb "
          f"(mean of {k}×{k} blocks at {res // 1000} kb); {np.isnan(np.diag(out)).sum()} masked bins")
    return out


def ctcf_sites(bed: str, chrom: str, start: int, end: int, binsize: int) -> list[dict]:
    """CTCF motifs in the region: position (bin), orientation and motif score.
    If several motifs fall in one bin, keep the highest-scoring one."""
    df = pd.read_csv(bed, sep="\t", header=None, names=["chrom", "start", "end", "name", "score", "strand"])
    df = df[(df.chrom == chrom) & (df.start >= start) & (df.end <= end)].copy()
    df["pos"] = (df.start - start) // binsize
    df = df.sort_values("score", ascending=False).drop_duplicates("pos").sort_values("pos")
    return [
        {"pos": int(r.pos), "orient": ">" if r.strand == "+" else "<", "score": round(float(r.score), 2), "bp": int(r.start)}
        for r in df.itertuples()
    ]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--region", default="chr2:19,200,000-20,200,000", help="must be in chr2 or chr17 for HFF_MicroC")
    ap.add_argument("--binsize", type=int, default=5000, help="bp per bin; the playground uses 5000 (200 bins = 1 Mb)")
    ap.add_argument("--dataset", default="HFF_MicroC", help="cooltools dataset with the .mcool")
    ap.add_argument("--ctcf", default="HFF_CTCF_binding", help="cooltools dataset with CTCF motif sites")
    ap.add_argument("--out", default=None, help="output file (default: data/<dataset>_<region>.json)")
    args = ap.parse_args()

    chrom, start, end = parse_region(args.region)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    print("downloading / reusing cached data in", DATA_DIR)
    mcool = cooltools.download_data(args.dataset, cache=True, data_dir=str(DATA_DIR))
    bed = cooltools.download_data(args.ctcf, cache=True, data_dir=str(DATA_DIR))

    m = binned_matrix(mcool, chrom, start, end, args.binsize)
    n = m.shape[0]
    assert m.shape == (n, n) and np.allclose(np.nan_to_num(m), np.nan_to_num(m.T)), "matrix must be square and symmetric"
    sites = ctcf_sites(bed, chrom, start, end, args.binsize)
    if n != 200 or args.binsize != 5000:
        print(f"  note: the playground expects 200 bins of 5 kb; this export has {n} bins of {args.binsize} bp")

    # Upper triangle (row by row, i ≤ j) with 4 significant digits, NaN → null: ~half the size.
    iu = np.triu_indices(n)
    upper = [None if np.isnan(v) else float(f"{v:.4g}") for v in m[iu]]
    out = {
        "format": "playground-real-region-v1",
        "region": {"chrom": chrom, "start": start, "end": end, "assembly": "hg38"},
        "binsize": args.binsize,
        "n": n,
        "upper": upper,                 # m[i][j] for i ≤ j, row-major
        "ctcf": sites,
        "source": {
            "contacts": f"cooltools dataset {args.dataset}: HFF Micro-C (Krietenstein et al. 2020), balanced",
            "ctcf": f"cooltools dataset {args.ctcf}: ENCODE ENCSR000DWQ peaks, JASPAR MA0139 motif",
        },
    }
    label = f"HFF Micro-C {chrom}:{start / 1e6:.1f}–{end / 1e6:.1f} Mb"
    out["label"] = label
    path = Path(args.out) if args.out else ROOT / "data" / f"{args.dataset}_{chrom}_{start / 1e6:.1f}-{end / 1e6:.1f}Mb.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out, separators=(",", ":")))
    print(f"  {len(sites)} CTCF motifs ({sum(s['score'] >= 8 for s in sites)} with score ≥ 8)")
    print(f"wrote {path} ({path.stat().st_size / 1024:.0f} KB)")
    update_manifest(path, label)


def update_manifest(path: Path, label: str) -> None:
    """Add/replace this export in data/index.json, the list the web app reads."""
    manifest = ROOT / "data" / "index.json"
    entries = json.loads(manifest.read_text()) if manifest.exists() else []
    rel = path.resolve().relative_to(ROOT).as_posix()
    entries = [e for e in entries if e["file"] != rel] + [{"file": rel, "label": label}]
    manifest.write_text(json.dumps(entries, indent=2) + "\n")
    print(f"updated {manifest.relative_to(ROOT)} ({len(entries)} region(s))")


if __name__ == "__main__":
    main()
