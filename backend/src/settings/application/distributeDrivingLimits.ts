// settings/application/distributeDrivingLimits.ts
// 走行の設定（最高速度・障害物検知で減速・停止を始める距離）を全車両に送る（SETTINGS-064・108）。
//   - publish … 設定が変わったときに、知らせに付いた今の値を送る（main/settings.ts が SettingsChanged につなぐ）
//   - publishFromSettings … 今の設定（無ければ既定値）を読んで送る（MQTT につながるたび。settings/inbound/drivingLimitsPublishing.ts）
// 車両が値をどう効かせるかは、車両の側（edge_ai の mqtt_bridge・speed_limit・安全ガード）が決める
import { drivingLimits, type SettingKey, type StoredSettings } from '@ve-con/domain';
import type { DrivingLimitsPublisher, Logger, SettingsStore } from './ports';

/** 車両に送る設定の項目（ほかの項目が変わっても送り直さない） */
export const DRIVING_LIMIT_KEYS: readonly SettingKey[] = ['maxSpeed', 'obstacle'];

export function makeDistributeDrivingLimits(deps: { store: SettingsStore; publisher: DrivingLimitsPublisher; logger: Logger }) {
  const { store, publisher, logger } = deps;
  // 送った回数。設定を読んでいる間に変更の知らせで新しい値を送ったら、読み終わった古い値は送らない（retain が古い値で上書きされないように）
  let sent = 0;
  return {
    /** 変わった項目が走行の設定なら、その値で送る */
    publishIfChanged(key: SettingKey, values: StoredSettings) {
      if (!DRIVING_LIMIT_KEYS.includes(key)) return;
      sent++;
      publisher.publish(drivingLimits(values));
    },
    async publishFromSettings() {
      const before = sent;
      try {
        const stored = await store.readStored();
        if (sent !== before) return;
        sent++;
        publisher.publish(drivingLimits(stored));
      } catch (e) {
        logger.error({ event: 'DRIVING_LIMITS_READ_FAILED', msg: '最高速度と障害物の距離を設定から読めなかった', err: e });
      }
    },
  };
}

export type DistributeDrivingLimits = ReturnType<typeof makeDistributeDrivingLimits>;
