-- MAP-077: demo_map の見本のマーカー 0〜3 は、中心の高さ 0.15 m（下辺の高さ 0.025 m）で、下辺の高さの下限 0.05 m より低かった。
-- 2026-12-10 に人間が決めたとおり、下辺の高さ 0.05 m（中心の高さ 0.175 m）に上げる。管理者がまだ直していない見本の値のときだけ上げ、上げたら版を 1 進める
WITH raised AS (
  UPDATE "marker_positions" SET "height_m" = 0.175
  WHERE "map_id" = 'demo_map' AND "marker_id" IN (0, 1, 2, 3) AND "mount" = 'wall' AND "height_m" = 0.15
  RETURNING 1
)
UPDATE "marker_maps" SET "revision" = "revision" + 1, "updated_at" = CURRENT_TIMESTAMP
WHERE "map_id" = 'demo_map' AND EXISTS (SELECT 1 FROM raised);
