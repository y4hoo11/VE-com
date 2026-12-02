// dispatch/outbound/prismaDispatchSettings.ts
// 自動割り当てが使う設定のポート（DispatchSettings）の実装。system_settings を読む。
// 電池のしきい値の読み方は設定と承認のコンテキストが持っているので、main/dispatch.ts から関数で受け取る（loadOpsSettings）
import type { PrismaClient } from '@prisma/client';
import type { DispatchSettings } from '../application/ports';
import { AUTO_DISPATCH_DEFAULT, AUTO_DISPATCH_KEY } from './autoDispatchSetting';

export interface PrismaDispatchSettingsOptions {
  loadBatteryThresholds: () => Promise<{ battMin: number; battWarn: number }>;
  mapSettingKey: string; // 設定「使用する地図の切り替え」の DB のキー
  defaultMapId: string; // まだ保存されていないときの地図
}

export class PrismaDispatchSettings implements DispatchSettings {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly opts: PrismaDispatchSettingsOptions,
  ) {}

  async autoDispatchEnabled() {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: AUTO_DISPATCH_KEY } });
    return (row?.value ?? AUTO_DISPATCH_DEFAULT) === 'ON';
  }

  async batteryThresholds() {
    const { battMin, battWarn } = await this.opts.loadBatteryThresholds();
    return { battMin, battWarn };
  }

  async activeMapId() {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: this.opts.mapSettingKey } });
    return row?.value || this.opts.defaultMapId;
  }
}
