// 地点のファイルを読む（spec/map/active-map.feature の MAP-021）。
// 使用する地図のための地点のファイルが無ければ、共通の地点のファイル（config/waypoints.yaml）があっても使わない
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { YamlWaypointFiles } from './yamlWaypointFiles';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waypoint-files-'));
  fs.mkdirSync(path.join(dir, 'waypoints'));
  // 共通の地点のファイルに Dock-A（x 1.0・y 2.0）がある
  fs.writeFileSync(path.join(dir, 'waypoints.yaml'), 'waypoints:\n  - name: Dock-A\n    x: 1.0\n    y: 2.0\n');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('地点のファイル', () => {
  test('MAP-021 その地図のための地点のファイルが無ければ、共通の地点のファイルは使わず、地点は無いものとする', () => {
    expect(new YamlWaypointFiles(dir).list('demo_map')).toEqual([]);
  });

  test('その地図のための地点のファイルがあれば、その地点を使う', () => {
    fs.writeFileSync(path.join(dir, 'waypoints', 'warehouse_a.yaml'), 'waypoints:\n  - name: Dock-B\n    x: 3.0\n    y: 4.0\n');
    expect(new YamlWaypointFiles(dir).list('warehouse_a').map((w) => w.name)).toEqual(['Dock-B']);
  });
});
