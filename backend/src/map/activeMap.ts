// map/activeMap.ts
// 使う地図（全車両共通。docs/agv_protocol.md 2-8）を車両に配る。前は shared/mqttService.ts にあった（地図のコンテキストはまだ層に分けていない）。
// 設定「使用する地図の切り替え」の DB のキーと、まだ保存されていないときの地図もここに置く（設定と承認・運行管理が使う）
import { mqttClient } from '../shared/config/mqtt';
import { prisma } from '../shared/config/database';

export const MAP_TOPIC = 'agv/config/map';
export const MAP_SETTING_KEY = 'map.active';
export const DEFAULT_MAP_ID = 'demo_map';
// 地図の名前（地図ファイルの名前）に使える文字
export const isMapId = (v: string) => /^[A-Za-z0-9_-]{1,64}$/.test(v);

/** 使う地図を全車両に知らせる（retain。あとから起動した車両も、つないだ時点で受け取る） */
export function publishActiveMap(mapId: string) {
  if (!isMapId(mapId)) {
    console.error(`[MQTT] 地図の名前が正しくないので送りません: ${mapId}`);
    return;
  }
  mqttClient.publish(MAP_TOPIC, JSON.stringify({ mapId }), { qos: 1, retain: true });
  console.log(`[MQTT送信] ${MAP_TOPIC}: ${mapId}（retain）`);
}

/** DB の設定（無ければ既定の地図）を送る */
export async function publishActiveMapFromDb() {
  try {
    const row = await prisma.systemSetting.findUnique({ where: { key: MAP_SETTING_KEY } });
    publishActiveMap(row?.value || DEFAULT_MAP_ID);
  } catch (e) {
    console.error('[MQTT] 使う地図を読めませんでした:', e);
  }
}

/**
 * つながるたびに、使う地図を retain で出し直す（ブローカーが再起動して retain が消えていても車両に届くように）。
 * 購読（shared/mqttInbox.ts の init）より後に呼ぶ（シナリオのテストは、地図が届いたことで購読が済んだと判断する）
 */
export function startActiveMapPublishing() {
  const sendMap = () => void publishActiveMapFromDb();
  mqttClient.on('connect', sendMap);
  if (mqttClient.connected) sendMap();
}
