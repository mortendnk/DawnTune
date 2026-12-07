#!/usr/bin/env python3
"""
DawnTune profile pipeline: all AutoEq measurements → 8 filters (LS 105 Hz + HS 10 kHz + 6 PK) for the Dawn Pro 2.

Usage (from the project folder):
    tools/.venv/Scripts/python tools/build-profiles.py [--limit N] [--only TEXT] [--jobs N]

Sources: ref/AutoEq (MIT) – measurements/, targets/, autoeq/ (code), dbtools/ (source→target mapping, manufacturer list),
results/crinacle/**/GraphicEQ.txt (crinacle raw measurements are not in the repo, only the finished EQ curve).

Differences from AutoEq:
- Shelves in RBJ slope form (S = Q), as the Dawn plays them (contour measurement), instead of AutoEq's Q-form.
- Fit at 48 kHz (the device plays the registers at the stream rate).
- 6 PK instead of 8, gain ±12 dB, PK Q 0.1..6.
- Preamp = −max(summed curve), rounded down to 0.1 dB.

Output: public/db/index.json, public/db/p/<id>.json, public/db/targets/*.json, public/db/meta.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import multiprocessing as mp
import os
import pathlib
import re
import sys
import time
import traceback

ROOT = pathlib.Path(__file__).resolve().parent.parent
AUTOEQ = ROOT / 'ref' / 'AutoEq'
OUT = ROOT / 'public' / 'db'
sys.path.insert(0, str(AUTOEQ))

import matplotlib  # noqa: E402

matplotlib.use('Agg')
import numpy as np  # noqa: E402
from autoeq import peq as aeq_peq  # noqa: E402
from autoeq.constants import DEFAULT_BASS_BOOST_GAINS, SAMPLE_REGEX  # noqa: E402
from autoeq.frequency_response import FrequencyResponse  # noqa: E402

FS = 48000
N_POINTS = 128
GRID = np.geomspace(20.0, 20000.0, N_POINTS)
SOURCE_PRIORITY = {'oratory1990': 0, 'crinacle': 1, 'Rtings': 2, 'Innerfidelity': 3}



# ---- Q30 feasibility as on the device (src/core/dsp.ts q30Violation, 96 kHz) ---------------------------------------

def q30_ok(t: str, fc: float, gain: float, q: float, fs: float = 96000.0) -> bool:
    a = math.sqrt(10 ** (gain / 20))
    w0 = fc * 6.283185307179586 / fs
    s, c = math.sin(w0), math.cos(w0)
    alpha = s / (2 * q)
    if t in ('LS', 'HS'):
        rad = (a + 1 / a) * (1 / q - 1) + 2
        if rad < 0:
            return False
        k = 2 * math.sqrt(a) * (s / 2) * math.sqrt(rad)
        if t == 'LS':
            b0, b1, b2 = a * ((a + 1) - (a - 1) * c + k), 2 * a * ((a - 1) - (a + 1) * c), a * ((a + 1) - (a - 1) * c - k)
            a0, a1, a2 = (a + 1) + (a - 1) * c + k, -2 * ((a - 1) + (a + 1) * c), (a + 1) + (a - 1) * c - k
        else:
            b0, b1, b2 = a * ((a + 1) + (a - 1) * c + k), -2 * a * ((a - 1) + (a + 1) * c), a * ((a + 1) + (a - 1) * c - k)
            a0, a1, a2 = (a + 1) - (a - 1) * c + k, 2 * ((a - 1) - (a + 1) * c), (a + 1) - (a - 1) * c - k
    else:
        b0, b1, b2, a0, a1, a2 = 1 + alpha * a, -2 * c, 1 - alpha * a, 1 + alpha / a, -2 * c, 1 - alpha / a
    vals = [b0 / a0, b1 / a0, b2 / a0, -a1 / a0, -a2 / a0]
    for i, v in enumerate(vals):
        x = v * 1073741824.0
        k_ = math.floor(x + 0.5) if i < 3 else -math.floor(-x + 0.5)
        if not (-2147483648 <= k_ <= 2147483647):
            return False
    return True


def max_feasible_gain(t: str, fc: float, q: float, hi: float = 12.0) -> float:
    g = hi
    while g > 0 and not q30_ok(t, fc, g, q):
        g = round(g - 0.1, 1)
    return g


# High shelf 10 kHz S 0.7: above +6.0 dB b0/b1 leave the signed-Q30 range (±2) → device rejects it.
HS_MAX_GAIN = max_feasible_gain('HS', 10000.0, 0.7)

PEQ_CONFIG = {
    'optimizer': {'min_std': 0.008},
    'filters': [
        {'type': 'LOW_SHELF', 'fc': 105.0, 'q': 0.7, 'min_gain': -12.0, 'max_gain': 12.0},
        {'type': 'HIGH_SHELF', 'fc': 10000.0, 'q': 0.7, 'min_gain': -12.0, 'max_gain': HS_MAX_GAIN},
    ] + [{'type': 'PEAKING', 'min_q': 0.1, 'max_q': 6.0, 'min_gain': -12.0, 'max_gain': 12.0}] * 6,
}


# ---- Device shelf model: RBJ slope form ---------------------------------------------------------------------------

def _slope_alpha(self):
    a = 10 ** (self.gain / 40)
    w0 = 2 * np.pi * self.fc / self._fs
    alpha = np.sin(w0) / 2 * np.sqrt((a + 1 / a) * (1 / self.q - 1) + 2)
    return a, w0, alpha


def _low_shelf(self):
    a, w0, alpha = _slope_alpha(self)
    c = np.cos(w0)
    a0 = (a + 1) + (a - 1) * c + 2 * np.sqrt(a) * alpha
    a1 = -(-2 * ((a - 1) + (a + 1) * c)) / a0
    a2 = -((a + 1) + (a - 1) * c - 2 * np.sqrt(a) * alpha) / a0
    b0 = (a * ((a + 1) - (a - 1) * c + 2 * np.sqrt(a) * alpha)) / a0
    b1 = (2 * a * ((a - 1) - (a + 1) * c)) / a0
    b2 = (a * ((a + 1) - (a - 1) * c - 2 * np.sqrt(a) * alpha)) / a0
    return 1.0, a1, a2, b0, b1, b2


def _high_shelf(self):
    a, w0, alpha = _slope_alpha(self)
    c = np.cos(w0)
    a0 = (a + 1) - (a - 1) * c + 2 * np.sqrt(a) * alpha
    a1 = -(2 * ((a - 1) - (a + 1) * c)) / a0
    a2 = -((a + 1) - (a - 1) * c - 2 * np.sqrt(a) * alpha) / a0
    b0 = (a * ((a + 1) + (a - 1) * c + 2 * np.sqrt(a) * alpha)) / a0
    b1 = (-2 * a * ((a - 1) + (a + 1) * c)) / a0
    b2 = (a * ((a + 1) + (a - 1) * c - 2 * np.sqrt(a) * alpha)) / a0
    return 1.0, a1, a2, b0, b1, b2


aeq_peq.LowShelf.biquad_coefficients = _low_shelf
aeq_peq.HighShelf.biquad_coefficients = _high_shelf


# ---- own response calculation (identical to src/core/dsp.ts) ------------------------------------------------------

def band_db(t: str, fc: float, gain: float, q: float, f: np.ndarray, fs: float = FS) -> np.ndarray:
    a = math.sqrt(10 ** (gain / 20))
    w0 = 2 * math.pi * fc / fs
    s, c = math.sin(w0), math.cos(w0)
    alpha = s / (2 * q)
    if t in ('LS', 'HS'):
        sa = s / 2 * math.sqrt((a + 1 / a) * (1 / q - 1) + 2)
        k = 2 * math.sqrt(a) * sa
        if t == 'LS':
            b0, b1, b2 = a * ((a + 1) - (a - 1) * c + k), 2 * a * ((a - 1) - (a + 1) * c), a * ((a + 1) - (a - 1) * c - k)
            a0, a1, a2 = (a + 1) + (a - 1) * c + k, -2 * ((a - 1) + (a + 1) * c), (a + 1) + (a - 1) * c - k
        else:
            b0, b1, b2 = a * ((a + 1) + (a - 1) * c + k), -2 * a * ((a - 1) + (a + 1) * c), a * ((a + 1) + (a - 1) * c - k)
            a0, a1, a2 = (a + 1) - (a - 1) * c + k, 2 * ((a - 1) - (a + 1) * c), (a + 1) - (a - 1) * c - k
    else:
        b0, b1, b2 = 1 + alpha * a, -2 * c, 1 - alpha * a
        a0, a1, a2 = 1 + alpha / a, -2 * c, 1 - alpha / a
    b0, b1, b2, a1, a2 = b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0
    w = 2 * np.pi * f / fs
    cw, c2w = np.cos(w), np.cos(2 * w)
    num = b0 * b0 + b1 * b1 + b2 * b2 + 2 * (b0 * b1 + b1 * b2) * cw + 2 * b0 * b2 * c2w
    den = 1 + a1 * a1 + a2 * a2 + 2 * (a1 + a1 * a2) * cw + 2 * a2 * c2w
    return 10 * np.log10(num / den)


def response_db(filters: list[dict], f: np.ndarray) -> np.ndarray:
    out = np.zeros_like(f)
    for flt in filters:
        out += band_db(flt['type'], flt['fc'], flt['gain'], flt['q'], f)
    return out


# ---- Target mapping (from AutoEq dbtools/create_webapp_data.py) ----------------------------------------------------

def load_target_mapping() -> list[tuple[str, str, str | None, str]]:
    src = (AUTOEQ / 'dbtools' / 'create_webapp_data.py').read_text(encoding='utf-8')
    code = src[src.index('    targets = ['):src.index('    for target in targets:')]

    class _P:
        def joinpath(self, *a):
            return pathlib.Path(*a)

    ns: dict = {'TARGETS_PATH': _P()}
    exec('\n'.join(line[4:] for line in code.splitlines()), ns)  # literal data only
    out = []
    for t in ns['targets']:
        for r in t.get('recommended', []):
            out.append((r['source'], r['form'], r.get('rig'), t['file'].stem))
    return out


TARGET_MAP = load_target_mapping()


def choose_target(source: str, form: str, rig: str | None) -> tuple[str, str]:
    """(target name, origin of the choice)"""
    for s, f, r, t in TARGET_MAP:
        if s == source and f == form and r == rig:
            return t, 'autoeq'
    for s, f, r, t in TARGET_MAP:
        if s == source and f == form and r is None:
            return t, 'autoeq-rigless'
    if rig and '5128' in rig:
        return ('JM-1 with Harman treble filter' if form != 'over-ear' else 'LMG 5128 0.6 without bass'), 'fallback-5128'
    for s, f, r, t in TARGET_MAP:  # same source, earbuds treated like in-ear
        if s == source and form == 'earbud' and f == 'in-ear' and r == rig:
            return t, 'fallback-earbud'
    return ('Harman over-ear 2018 without bass' if form == 'over-ear' else 'AutoEq in-ear'), 'fallback-form'


# ---- Names ---------------------------------------------------------------------------------------------------------

class Manufacturers:
    def __init__(self):
        self.true_name: dict[str, str] = {}
        for line in (AUTOEQ / 'dbtools' / 'manufacturers.tsv').read_text(encoding='utf-8').splitlines():
            names = [n.strip() for n in line.split('\t') if n.strip()]
            if names:
                for n in names:
                    self.true_name[n.lower()] = names[0]

    def split(self, name: str) -> tuple[str, str]:
        words = name.split(' ')
        for n in range(len(words), 0, -1):
            cand = ' '.join(words[:n]).lower()
            if cand in self.true_name:
                return self.true_name[cand], ' '.join(words[n:]).strip()
        return words[0], ' '.join(words[1:]).strip()


MANUFACTURERS = Manufacturers()
PAREN_TAIL = re.compile(r'\s*\(([^()]*)\)\s*$')


def parse_name(raw: str) -> dict:
    sample = None
    m = SAMPLE_REGEX.search(raw)
    if m:
        sample = m.group(0).strip()[1:-1]
        raw = raw[:m.start()]
    variants = []
    rest = raw.strip()
    while True:
        m = PAREN_TAIL.search(rest)
        if not m or m.start() == 0:
            break
        variants.insert(0, m.group(1).strip())
        rest = rest[:m.start()].strip()
    manufacturer, model = MANUFACTURERS.split(rest)
    if not model:
        model = rest
    return {'manufacturer': manufacturer, 'model': model, 'variant': ', '.join(variants), 'sample': sample}


def group_key(p: dict) -> str:
    norm = lambda s: re.sub(r'[\s\-_]+', ' ', s.lower()).strip()  # noqa: E731
    return f"{norm(p['manufacturer'])}|{norm(p['model'])}|{norm(p['variant'])}"


# ---- Collecting inputs ---------------------------------------------------------------------------------------------

def collect() -> list[dict]:
    items = []
    meas = AUTOEQ / 'measurements'
    for src_dir in sorted(p for p in meas.iterdir() if p.is_dir()):
        source = src_dir.name
        data = src_dir / 'data'
        if not data.exists():
            continue
        for csv in sorted(data.rglob('*.csv')):
            rel = csv.relative_to(data).parts
            form = rel[0]
            rig = rel[1] if len(rel) == 3 else None
            items.append({'kind': 'measurement', 'path': str(csv), 'source': source, 'form': form, 'rig': rig, 'name': csv.stem})
    cri = AUTOEQ / 'results' / 'crinacle'
    for geq in sorted(cri.rglob('* GraphicEQ.txt')):
        rigform = geq.parent.parent.name  # e.g. "711 in-ear"
        m = re.match(r'^(.*) (in-ear|over-ear|earbud)$', rigform)
        if not m:
            continue
        items.append({'kind': 'graphiceq', 'path': str(geq), 'source': 'crinacle', 'form': m.group(2), 'rig': m.group(1),
                      'name': geq.parent.name})
    return items


def profile_id(item: dict) -> str:
    key = f"{item['source']}|{item['form']}|{item['rig']}|{item['name']}"
    return hashlib.sha1(key.encode('utf-8')).hexdigest()[:10]


# ---- Fit -----------------------------------------------------------------------------------------------------------

_TARGET_CACHE: dict[str, FrequencyResponse] = {}


def load_target(name: str) -> FrequencyResponse:
    if name not in _TARGET_CACHE:
        fr = FrequencyResponse.read_csv(str(AUTOEQ / 'targets' / f'{name}.csv'))
        fr.interpolate()
        fr.center()
        _TARGET_CACHE[name] = fr
    return _TARGET_CACHE[name].copy()


def read_graphic_eq(path: str) -> tuple[np.ndarray, np.ndarray]:
    text = pathlib.Path(path).read_text(encoding='utf-8')
    body = text.split(':', 1)[1]
    pairs = [p.strip().split() for p in body.split(';') if p.strip()]
    f = np.array([float(a) for a, _ in pairs])
    g = np.array([float(b) for _, b in pairs])
    return f, g


def round_filters(peq) -> list[dict]:
    names = {'LowShelf': 'LS', 'HighShelf': 'HS', 'Peaking': 'PK'}
    out = []
    for flt in peq.filters:
        out.append({
            'type': names[flt.__class__.__name__],
            'fc': int(round(float(flt.fc))),
            'q': round(float(flt.q), 2),
            'gain': round(float(flt.gain), 1),
        })
    # order: LS, HS, then PK by frequency
    shelves = [x for x in out if x['type'] != 'PK']
    peaks = sorted((x for x in out if x['type'] == 'PK'), key=lambda x: x['fc'])
    return shelves + peaks


def fit(item: dict) -> dict:
    target_name, target_how = choose_target(item['source'], item['form'], item['rig'])
    bass = float(DEFAULT_BASS_BOOST_GAINS.get(target_name, 0.0))
    target = load_target(target_name)
    if item['kind'] == 'measurement':
        fr = FrequencyResponse.read_csv(item['path'])
        fr.process(target=target, min_mean_error=True, bass_boost_gain=bass, fs=FS)
        measured = np.interp(np.log(GRID), np.log(fr.frequency), fr.raw)
        approx = False
    else:
        f, g = read_graphic_eq(item['path'])
        eq = FrequencyResponse(name=item['name'], frequency=f, raw=g)
        eq.interpolate()
        band = (eq.frequency >= 200) & (eq.frequency <= 5000)
        g_shift = eq.raw - np.mean(eq.raw[band])  # GraphicEQ is normalized; mean over 200 Hz–5 kHz = 0
        fr = FrequencyResponse(name=item['name'], frequency=eq.frequency, raw=np.zeros_like(eq.frequency))
        fr.compensate(target, bass_boost_gain=bass, fs=FS)
        fr.equalization = g_shift
        # Approximate measurement: target (with bass boost) − EQ
        measured = np.interp(np.log(GRID), np.log(fr.frequency), fr.target - g_shift)
        measured -= np.interp(math.log(1000), np.log(GRID), measured)
        approx = True
    peqs = fr.optimize_parametric_eq(PEQ_CONFIG, FS)
    filters = round_filters(peqs[0])
    clamped = 0
    for flt in filters:  # Safeguard: check every filter with the device math, lower the gain if necessary
        while not q30_ok(flt['type'], flt['fc'], flt['gain'], flt['q']) and abs(flt['gain']) > 0:
            flt['gain'] = round(flt['gain'] - math.copysign(0.1, flt['gain']), 1)
            clamped += 1
    eq_grid = np.interp(np.log(GRID), np.log(fr.frequency), fr.equalization)
    ours = response_db(filters, GRID)
    w = (GRID <= 10000)
    err = float(np.sqrt(np.mean((ours[w] - eq_grid[w]) ** 2)))
    scan = np.geomspace(20, 20000, 1024)
    peak = float(np.max(response_db(filters, scan)))
    preamp = 0.0 if peak <= 0 else math.floor(-peak * 10 + 1e-6) / 10
    return {
        'filters': filters, 'preamp': preamp, 'target': target_name, 'targetHow': target_how, 'bassBoost': bass,
        'fr': [round(float(x), 2) for x in measured], 'approx': approx, 'err': round(err, 3), 'clamped': clamped,
    }


def work(item: dict) -> tuple[dict, dict | None, str | None]:
    try:
        return item, fit(item), None
    except Exception as e:  # noqa: BLE001
        return item, None, f'{type(e).__name__}: {e}\n{traceback.format_exc(limit=2)}'


# ---- Targets -------------------------------------------------------------------------------------------------------

def slug(s: str) -> str:
    return re.sub(r'[^a-z0-9]+', '-', s.lower()).strip('-')


def write_targets() -> list[dict]:
    out_dir = OUT / 'targets'
    out_dir.mkdir(parents=True, exist_ok=True)
    index = []
    for csv in sorted((AUTOEQ / 'targets').glob('*.csv')):
        try:
            fr = FrequencyResponse.read_csv(str(csv))
        except Exception as e:  # noqa: BLE001 – e.g. 'All Harman Targets.csv' is a collection table
            print(f'  Target skipped: {csv.name} ({e})', flush=True)
            continue
        fr.interpolate()
        y = np.interp(np.log(GRID), np.log(fr.frequency), fr.raw)
        y -= np.interp(math.log(1000), np.log(GRID), y)
        tid = slug(csv.stem)
        (out_dir / f'{tid}.json').write_text(json.dumps({'id': tid, 'name': csv.stem, 'bassBoost': DEFAULT_BASS_BOOST_GAINS.get(csv.stem, 0.0),
                                                         'fr': [round(float(v), 2) for v in y]}, separators=(',', ':')), encoding='utf-8')
        index.append({'id': tid, 'name': csv.stem})
    (out_dir / 'index.json').write_text(json.dumps(index, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    return index


# ---- Main ----------------------------------------------------------------------------------------------------------

def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--only', default='')
    ap.add_argument('--jobs', type=int, default=max(1, (os.cpu_count() or 2) - 1))
    args = ap.parse_args()

    t0 = time.time()
    items = collect()
    if args.only:
        items = [i for i in items if args.only.lower() in i['name'].lower()]
    if args.limit:
        items = items[:args.limit]
    print(f'{len(items)} measurements, {args.jobs} processes', flush=True)

    (OUT / 'p').mkdir(parents=True, exist_ok=True)
    targets = write_targets()
    print(f'{len(targets)} targets written', flush=True)

    results = []
    errors = []
    with mp.Pool(args.jobs) as pool:
        for n, (item, res, err) in enumerate(pool.imap_unordered(work, items, chunksize=4), 1):
            if err:
                errors.append({'item': item, 'error': err})
            else:
                results.append((item, res))
            if n % 250 == 0 or n == len(items):
                print(f'  {n}/{len(items)}  ({time.time() - t0:.0f} s)', flush=True)

    # Group, prioritize, write output
    groups: dict[str, list] = {}
    for item, res in results:
        p = parse_name(item['name'])
        groups.setdefault(group_key(p), []).append((item, res, p))
    rows = []
    stats = {'models': len(groups), 'profiles': 0, 'errors': len(errors), 'approx': 0, 'targetHow': {}}
    for key, members in groups.items():
        members.sort(key=lambda m: (SOURCE_PRIORITY.get(m[0]['source'], 4), m[2]['sample'] is not None, m[0]['rig'] or '', m[0]['name']))
        head = members[0][2]
        for rank, (item, res, p) in enumerate(members):
            pid = profile_id(item)
            variant = head['variant']
            label = item['source'] + (f" · {item['rig']}" if item['rig'] else '') + (f" · {p['sample']}" if p['sample'] else '')
            doc = {
                'id': pid, 'manufacturer': head['manufacturer'], 'model': head['model'], 'variant': variant, 'form': item['form'],
                'source': item['source'], 'rig': item['rig'], 'label': label, 'sourceName': item['name'], **res,
            }
            (OUT / 'p' / f'{pid}.json').write_text(json.dumps(doc, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
            rows.append([pid, head['manufacturer'], head['model'], variant, item['form'], item['source'], item['rig'] or '', 1 if rank == 0 else 0])
            stats['profiles'] += 1
            stats['approx'] += 1 if res['approx'] else 0
            stats['clampedProfiles'] = stats.get('clampedProfiles', 0) + (1 if res['clamped'] else 0)
            stats['targetHow'][res['targetHow']] = stats['targetHow'].get(res['targetHow'], 0) + 1
    rows.sort(key=lambda r: (r[1].lower(), r[2].lower(), r[3].lower(), -r[7]))
    (OUT / 'index.json').write_text(json.dumps({
        'v': 1, 'fields': ['id', 'manufacturer', 'model', 'variant', 'form', 'source', 'rig', 'recommended'], 'rows': rows,
    }, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    errs = [r[1]['err'] for r in results]
    meta = {
        'generated': time.strftime('%Y-%m-%d'), 'autoeqCommit': git_head(), 'grid': [round(float(f), 3) for f in GRID], 'fs': FS,
        'config': f'LS 105 Hz S 0.7 + HS 10 kHz S 0.7 (Slope-Form, max +{HS_MAX_GAIN} dB due to Q30) + 6 PK, Gain ±12 dB, PK-Q 0.1..6',
        'stats': {**stats, 'errMedian': round(float(np.median(errs)), 3) if errs else None, 'errP95': round(float(np.percentile(errs, 95)), 3) if errs else None},
    }
    (OUT / 'meta.json').write_text(json.dumps(meta, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')
    (ROOT / 'tools' / 'build-errors.json').write_text(json.dumps(errors, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps(meta['stats'], ensure_ascii=False))
    print(f'done in {time.time() - t0:.0f} s')


def git_head() -> str:
    head = (AUTOEQ / '.git' / 'HEAD')
    try:
        ref = head.read_text().strip()
        if ref.startswith('ref:'):
            return (AUTOEQ / '.git' / ref[5:]).read_text().strip()
        return ref
    except OSError:
        return 'unknown'


if __name__ == '__main__':
    main()
