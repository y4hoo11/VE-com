// settings/outbound/mqttDrivingLimitsPublisher.ts
// 走行の設定を全車両に送る（MQTT の agv/config/driving。QoS 1・retain：あとからつながった車両も、つないだ時点で受け取る。SETTINGS-064・108）。
// 中身の項目の名前は、車両のファイル（edge_ai の robot.yaml の safety.stop_distance など）にそろえて snake_case にする：
//   { max_speed: 最高速度 [m/s], obstacle_distance: 障害物検知で減速・停止を始める距離 [m] }（docs/agv_protocol.md 2-11）
import type { MqttClient } from 'mqtt';
import type { DrivingLimits } from '@ve-con/domain';
import type { DrivingLimitsPublisher } from '../application/ports';
import { log } from '../log';

export const DRIVING_TOPIC = 'agv/config/driving';

export const toVehicleDrivingLimits = (limits: DrivingLimits) => ({ max_speed: limits.maxSpeed, obstacle_distance: limits.obstacleDistance });

export class MqttDrivingLimitsPublisher implements DrivingLimitsPublisher {
  constructor(private readonly client: MqttClient) {}

  publish(limits: DrivingLimits) {
    this.client.publish(DRIVING_TOPIC, JSON.stringify(toVehicleDrivingLimits(limits)), { qos: 1, retain: true });
    log.info({
      event: 'DRIVING_LIMITS_PUBLISHED',
      msg: `最高速度 ${limits.maxSpeed} m/s・障害物の距離 ${limits.obstacleDistance} m を全車両に送った（retain）`,
      detail: { topic: DRIVING_TOPIC, ...limits },
    });
  }
}
