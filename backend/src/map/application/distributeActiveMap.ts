// map/application/distributeActiveMap.ts
// 使う地図（全車両共通。docs/agv_protocol.md 2-8）を車両に配る。前は map/activeMap.ts。
//   - publish … 地図を指定して配る（設定で使う地図が変わったとき。main/map.ts が設定と承認のイベントにつなぐ）
//   - publishFromSettings … 今の設定（無ければ既定の地図）を配る（MQTT につながるたび。map/inbound/activeMapPublishing.ts）。
//     設定を読めなければ配らず、管理者に知らせる（MAP-032）
import { isMapId } from '@ve-con/domain';
import type { ActiveMapPublisher, ActiveMapSetting, Logger, MapAdminNotices } from './ports';

export function makeDistributeActiveMap(deps: { setting: ActiveMapSetting; publisher: ActiveMapPublisher; logger: Logger; notices: MapAdminNotices }) {
  const { setting, publisher, logger, notices } = deps;

  const publish = (mapId: string) => {
    if (!isMapId(mapId)) {
      logger.error({ event: 'MAP_ID_INVALID', msg: `地図の名前が正しくないので送らない: ${mapId}`, detail: { mapId } });
      return;
    }
    publisher.publish(mapId);
  };

  return {
    publish,
    async publishFromSettings() {
      try {
        publish(await setting.activeMapId());
      } catch (e) {
        logger.error({ event: 'MAP_READ_FAILED', msg: '使う地図を設定から読めなかった', err: e });
        notices.activeMapNotSent();
      }
    },
  };
}

export type DistributeActiveMap = ReturnType<typeof makeDistributeActiveMap>;
