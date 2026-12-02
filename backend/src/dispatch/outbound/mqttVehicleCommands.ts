// dispatch/outbound/mqttVehicleCommands.ts
// 車両への命令のポート（VehicleCommands）の MQTT での実装。agv/{id}/command に送る（形は docs/agv_protocol.md 2-1。今の形のまま）。
// 命令は QoS 1（ブローカーに届くまで送り直す）で送る（docs/architecture.md の 11.1）。
// つながっていない間に送った命令は、mqtt.js が覚えておき、つながったときに送る
import type { MqttClient } from 'mqtt';
import type { VehicleCommands } from '../application/ports';

export class MqttVehicleCommands implements VehicleCommands {
  constructor(private readonly client: MqttClient) {}

  isConnected() {
    return this.client.connected;
  }

  assignTask(vehicleId: string, task: { taskId: string; title: string; startLocation: string | null; targetLocation: string | null }) {
    this.send(vehicleId, {
      type: 'TASK_ASSIGN',
      taskId: task.taskId,
      taskTitle: task.title,
      startLocation: task.startLocation,
      targetLocation: task.targetLocation,
    });
  }

  cancelTask(vehicleId: string, taskId: string) {
    this.send(vehicleId, { action: 'CANCEL_TASK', taskId });
  }

  private send(vehicleId: string, command: object) {
    const topic = `agv/${vehicleId}/command`;
    this.client.publish(topic, JSON.stringify(command), { qos: 1 });
    console.log(`[MQTT送信] ${topic}:`, command);
  }
}
