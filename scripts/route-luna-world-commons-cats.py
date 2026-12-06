#!/usr/bin/env python3
"""World tiles of Commons category contents, step 2 (DuckDB, on disk).

Reads the TSVs of step 1 (route-luna-world-commons-cats.cjs convert):
  lt.tsv    lt_id, category name            (linktarget, namespace 14)
  page.tsv  page_id, namespace, name        (page, namespaces 6 and 14)
  geo.tsv   page_id, super tile             (geo_tags, Earth)
  cl.tsv    member page_id, lt_id, S|F, sort key hex (S only)   (categorylinks)
Writes one gzip TSV per super tile: category, kind (S/F/E/L), member, see
scripts/lib/route-luna-world-cats.cjs, plus world-cats-manifest.json.

  python3 -I scripts/route-luna-world-commons-cats.py --work DIR --out DIR [--temp DIR] [--memory 12GB] [--dump-date YYYYMMDD]
"""
import argparse, datetime, glob, json, os, shutil

LIMIT = 500


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--work', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--temp')
    ap.add_argument('--memory', default='12GB')
    ap.add_argument('--threads', type=int, default=0)
    ap.add_argument('--dump-date')
    ap.add_argument('--drop-inputs', action='store_true', help='delete each TSV once it is loaded (disk space)')
    ap.add_argument('--phase', choices=['all', 'load', 'tiles'], default='all',
                    help='load: TSVs -> cats.duckdb (kept for a retry); tiles: cats.duckdb -> tiles')
    a = ap.parse_args()
    import duckdb
    os.makedirs(a.out, exist_ok=True)
    db = os.path.join(a.work, 'cats.duckdb')
    if a.phase != 'tiles' and os.path.exists(db):
        os.remove(db)
    con = duckdb.connect(db)
    con.execute(f"SET temp_directory='{a.temp or os.path.join(a.work, 'tmp')}'")
    con.execute(f"SET memory_limit='{a.memory}'")
    con.execute("SET max_temp_directory_size='500GB'")  # bounded by the free disk
    con.execute("SET preserve_insertion_order=false")
    if a.threads:
        con.execute(f"SET threads={a.threads}")

    def tsv(name, cols):
        spec = '{' + ','.join(f"'{k}':'{v}'" for k, v in cols) + '}'
        return (f"read_csv('{os.path.join(a.work, name)}', delim='\t', header=false, quote='', escape='', "
                f"auto_detect=false, null_padding=true, columns={spec})")

    def step(label, sql, drop=None):
        t = datetime.datetime.now()
        con.execute(sql)
        if drop and a.drop_inputs:
            os.remove(os.path.join(a.work, drop))
        free = shutil.disk_usage(a.work).free / 1e9
        print(f'[{t.strftime("%H:%M:%S")}] {label} ({(datetime.datetime.now() - t).seconds}s, {free:.0f} GB free)', flush=True)

    if a.phase != 'tiles':
        step('linktarget', f"CREATE TABLE lt AS SELECT * FROM {tsv('lt.tsv', [('lt', 'UBIGINT'), ('title', 'VARCHAR')])}", 'lt.tsv')
        step('page', f"CREATE TABLE pg AS SELECT * FROM {tsv('page.tsv', [('id', 'UINTEGER'), ('ns', 'UTINYINT'), ('title', 'VARCHAR')])}", 'page.tsv')
        step('geo', f"CREATE TABLE geo AS SELECT DISTINCT id, tile FROM {tsv('geo.tsv', [('id', 'UINTEGER'), ('tile', 'VARCHAR')])}", 'geo.tsv')
        step('categorylinks', f"CREATE TABLE cl AS SELECT * FROM {tsv('cl.tsv', [('src', 'UINTEGER'), ('lt', 'UBIGINT'), ('t', 'VARCHAR'), ('sk', 'VARCHAR')])}", 'cl.tsv')
        # Subcategory position in the API answer (sort key, then page id), so the
        # tiles need no global sort.
        step('subcategory order', "CREATE TABLE srank AS SELECT lt, src, row_number() OVER (PARTITION BY lt ORDER BY sk, src) AS r FROM cl WHERE t = 'S'")
        step('drop sort keys', "ALTER TABLE cl DROP COLUMN sk")
        # File + subcategory members per category (what cmtype=file|subcat counts).
        step('sizes', "CREATE TABLE size AS SELECT lt, count(*)::UINTEGER AS n FROM cl GROUP BY lt")
        step('categories', "CREATE TABLE cat AS SELECT lt.lt, lt.title, p.id AS page_id FROM lt "
                           "LEFT JOIN (SELECT id, title FROM pg WHERE ns = 14) p USING (title)")
        # Placement: own coordinates of the category page, or a geotagged file in it.
        step('placement', "CREATE TABLE placed AS "
                          "SELECT c.lt, g.tile FROM cat c JOIN geo g ON g.id = c.page_id "
                          "UNION SELECT cl.lt, g.tile FROM cl JOIN geo g ON g.id = cl.src WHERE cl.t = 'F'")
        # Direct subcategories of a placed category with a complete answer go along.
        step('subcategories', f"CREATE TABLE placed2 AS SELECT lt, tile FROM placed "
                              f"UNION SELECT c2.lt, p.tile FROM placed p JOIN size s ON s.lt = p.lt AND s.n <= {LIMIT} "
                              f"JOIN cl ON cl.lt = p.lt AND cl.t = 'S' JOIN cat c2 ON c2.page_id = cl.src")
        con.execute("DROP TABLE placed; DROP TABLE lt; DROP TABLE geo; CHECKPOINT")
        if a.phase == 'load':
            print('loaded: ' + db, flush=True)
            return
    stats = con.execute(f"""SELECT count(*), count(DISTINCT p.lt),
        count(*) FILTER (WHERE s.n > {LIMIT}), count(*) FILTER (WHERE s.n IS NULL)
        FROM placed2 p LEFT JOIN size s USING (lt)""").fetchone()
    members = con.execute(f"SELECT coalesce(sum(s.n), 0) FROM placed2 p JOIN size s USING (lt) WHERE s.n <= {LIMIT}").fetchone()[0]
    print(json.dumps({'placements': stats[0], 'categories': stats[1], 'large': stats[2], 'empty': stats[3], 'member_lines': members}), flush=True)
    if members > 4e9:
        raise SystemExit(f'{members} member lines: too large for tiles, placement rule needs review')
    parts = os.path.join(a.work, 'parts')
    shutil.rmtree(parts, ignore_errors=True)
    step('write tiles', f"""COPY (
          SELECT p.tile, c.title AS cat, 'L' AS kind, '' AS member, '' AS r FROM placed2 p JOIN cat c USING (lt) JOIN size s USING (lt) WHERE s.n > {LIMIT}
          UNION ALL SELECT p.tile, c.title, 'E', '', '' FROM placed2 p JOIN cat c USING (lt) LEFT JOIN size s USING (lt) WHERE s.n IS NULL
          UNION ALL SELECT p.tile, c.title, cl.t, m.title, coalesce(CAST(sr.r AS VARCHAR), '') FROM placed2 p JOIN size s ON s.lt = p.lt AND s.n <= {LIMIT}
            JOIN cat c ON c.lt = p.lt JOIN cl ON cl.lt = p.lt JOIN pg m ON m.id = cl.src
            LEFT JOIN srank sr ON sr.lt = cl.lt AND sr.src = cl.src AND cl.t = 'S')
      TO '{parts}' (FORMAT csv, DELIMITER '\t', HEADER false, QUOTE '', ESCAPE '', PARTITION_BY (tile), COMPRESSION gzip)""")
    tiles = {}
    for d in sorted(glob.glob(os.path.join(parts, 'tile=*'))):
        tile = os.path.basename(d)[5:]
        target = os.path.join(a.out, f'world-cats-{tile}.tsv.gz')
        with open(target, 'wb') as out:
            for f in sorted(glob.glob(os.path.join(d, '*'))):
                with open(f, 'rb') as src:
                    shutil.copyfileobj(src, out)  # gzip members may be concatenated
        tiles[tile] = os.path.getsize(target)
    shutil.rmtree(parts, ignore_errors=True)
    manifest = {'schema': 1, 'kind': 'luna_world_commons_cats', 'dump_date': a.dump_date,
                'built_at': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'super_tile_deg': 10, 'member_limit': LIMIT,
                'placements': stats[0], 'categories': stats[1], 'large_placements': stats[2], 'empty_placements': stats[3],
                'member_lines': members, 'tiles': tiles, 'bytes': sum(tiles.values())}
    with open(os.path.join(a.out, 'world-cats-manifest.json'), 'w') as f:
        json.dump(manifest, f, indent=1)
        f.write('\n')
    print(json.dumps({k: v for k, v in manifest.items() if k != 'tiles'} | {'tile_count': len(tiles)}))


if __name__ == '__main__':
    main()
