// safety/outbound/mqttSafetyCommands.ts
// 安全の命令のポート（SafetyCommands）の MQTT での実装。agv/{id}/command に送る（形は docs/agv_protocol.md 2-1。今の形のまま）。
// QoS は今のまま 0（オプションを付けずに送る）。緊急停止を QoS 1 にする・届いたかを確かめて送り直す（FLEET-036・037。@ready）は、まだ入れていない（docs/architecture.md の 11.1）。
// つながっていない間に送った命令は、mqtt.js が覚えておき、つながったときに送る
import type { MqttClient } from 'mqtt';
import type { SafetyCommands } from '../application/ports';
import { loggerFor } from '../../shared/outbound/logging';

const log = loggerFor('safety');

export class MqttSafetyCommands implements SafetyCommands {
  constructor(private readonly client: MqttClient) {}

  isConnected() {
    return this.client.connected;
  }

  emergencyStop(vehicleId: string) {
    const topic = `agv/${vehicleId}/command`;
    const command = { action: 'EMERGENCY_STOP' };
    this.client.publish(topic, JSON.stringify(command));
    log.warn({ event: 'COMMAND_SENT', msg: `${vehicleId} に緊急停止の命令を送った`, vehicleId, detail: { topic, command } });
  }

  pause(vehicleId: string) {
    this.send(vehicleId, { action: 'PAUSE' });
  }

  clearEmergency(vehicleId: string) {
    this.send(vehicleId, { action: 'CLEAR_EMERGENCY' });
  }

  private send(vehicleId: string, command: object) {
    const topic = `agv/${vehicleId}/command`;
    this.client.publish(topic, JSON.stringify(command));
    log.info({ event: 'COMMAND_SENT', msg: `${topic} に命令を送った`, vehicleId, detail: { topic, command } });
  }
}
