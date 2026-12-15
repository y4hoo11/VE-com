-- 地点（地図ごと。spec/map/waypoint-editing.feature の MAP-043〜061）。地点のファイルの中身は、地図ごとに初めて直すときに運行管理システムが写す
CREATE TABLE "waypoint_maps" (
    "map_id" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waypoint_maps_pkey" PRIMARY KEY ("map_id")
);

CREATE TABLE "waypoints" (
    "map_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "x" DOUBLE PRECISION NOT NULL,
    "y" DOUBLE PRECISION NOT NULL,
    "theta_deg" DOUBLE PRECISION NOT NULL,
    "aliases" TEXT[],
    "charger" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "waypoints_pkey" PRIMARY KEY ("map_id","name")
);

CREATE TABLE "waypoint_changes" (
    "id" TEXT NOT NULL,
    "map_id" TEXT NOT NULL,
    "waypoint_name" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "changed_by_user_id" TEXT,
    "changed_by_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waypoint_changes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "waypoint_changes_map_id_created_at_idx" ON "waypoint_changes"("map_id", "created_at");

ALTER TABLE "waypoints" ADD CONSTRAINT "waypoints_map_id_fkey" FOREIGN KEY ("map_id") REFERENCES "waypoint_maps"("map_id") ON DELETE CASCADE ON UPDATE CASCADE;
