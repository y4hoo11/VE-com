-- マーカーの位置（地図ごと。spec/map/marker-editing.feature の MAP-062〜078）
CREATE TABLE "marker_maps" (
    "map_id" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "marker_maps_pkey" PRIMARY KEY ("map_id")
);

CREATE TABLE "marker_positions" (
    "map_id" TEXT NOT NULL,
    "marker_id" INTEGER NOT NULL,
    "mount" TEXT NOT NULL,
    "x" DOUBLE PRECISION NOT NULL,
    "y" DOUBLE PRECISION NOT NULL,
    "height_m" DOUBLE PRECISION,
    "yaw_deg" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "marker_positions_pkey" PRIMARY KEY ("map_id","marker_id")
);

CREATE TABLE "marker_changes" (
    "id" TEXT NOT NULL,
    "map_id" TEXT NOT NULL,
    "marker_id" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "changed_by_user_id" TEXT,
    "changed_by_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marker_changes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "marker_changes_map_id_created_at_idx" ON "marker_changes"("map_id", "created_at");

ALTER TABLE "marker_positions" ADD CONSTRAINT "marker_positions_map_id_fkey" FOREIGN KEY ("map_id") REFERENCES "marker_maps"("map_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- MAP-077: 今のマーカーの位置（edge_ai/ros2_ws/src/agv_vision/config/markers.yaml の見本のマーカー 0〜3）を、demo_map のものとして残す
INSERT INTO "marker_maps" ("map_id", "revision", "updated_at") VALUES ('demo_map', 0, CURRENT_TIMESTAMP);
INSERT INTO "marker_positions" ("map_id", "marker_id", "mount", "x", "y", "height_m", "yaw_deg") VALUES
    ('demo_map', 0, 'wall', -2.25, 1.0, 0.15, -90),
    ('demo_map', 1, 'wall', 1.0, 0.5, 0.15, 180),
    ('demo_map', 2, 'wall', 0.0, -4.85, 0.15, 90),
    ('demo_map', 3, 'wall', -4.85, -2.0, 0.15, 0);
