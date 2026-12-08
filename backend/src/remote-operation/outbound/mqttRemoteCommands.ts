// remote-operation/outbound/mqttRemoteCommands.ts
// 遠隔操作の命令のポート（RemoteCommands）の MQTT での実装。agv/{id}/command に送る（形は docs/agv_protocol.md 2-1。今の形のまま）。
// QoS は今のまま 0（オプションを付けずに送る）。命令の見分け方が type（RETURN_HOME・GOTO）と action（それ以外）の2通りあるのも今のまま（10.3）
import type { MqttClient } from 'mqtt';
import type { VehicleCommand } from '@ve-con/domain';
import type { RemoteCommands } from '../application/ports';
import { loggerFor } from '../../shared/outbound/logging';

const log = loggerFor('remote-operation');

/** 命令を、車両に送る形にする */
export function toCommandPayload(c: VehicleCommand): object {
  switch (c.type) {
    case 'PAUSE':
    case 'RESUME':
    case 'CONFIRM':
      return { action: c.type };
    case 'RETURN_HOME':
      return { type: 'RETURN_HOME' };
    case 'GOTO':
      return 'target' in c ? { type: 'GOTO', target: c.target } : { type: 'GOTO', x: c.x, y: c.y };
    case 'SET_POSE':
      return { action: 'SET_POSE', x: c.x, y: c.y, theta: c.theta };
  }
}

export class MqttRemoteCommands implements RemoteCommands {
  constructor(private readonly client: MqttClient) {}

  isConnected() {
    return this.client.connected;
  }

  manualDrive(vehicleId: string, linear: number, angular: number) {
    this.publish(vehicleId, { action: 'MANUAL_DRIVE', linear, angular });
  }

  send(vehicleId: string, command: VehicleCommand) {
    this.publish(vehicleId, toCommandPayload(command));
  }

  private publish(vehicleId: string, command: object) {
    const topic = `agv/${vehicleId}/command`;
    this.client.publish(topic, JSON.stringify(command));
    log.info({ event: 'COMMAND_SENT', msg: `${topic} に命令を送った`, vehicleId, detail: { topic, command } });
  }
}
