// dispatch/outbound/mqttVehicleCommands.ts
// 車両への命令のポート（VehicleCommands）の MQTT での実装。agv/{id}/command に送る（形は docs/agv_protocol.md 2-1。今の形のまま）。
// 中止（CANCEL_TASK）は QoS 1（ブローカーに届くまで送り直す。二重に届いても害が無い）。
// 割り当て（TASK_ASSIGN）は QoS 0 のまま。QoS 1 は「最低1回」なので二重に届きうるが、車両（mission.py）は終えたあとに遅れて届いた
// 同じ taskId の TASK_ASSIGN を捨てずに、同じ運搬をもう一度走り出すため。車両の側で二重を捨てられるようになったら QoS 1 にする（docs/architecture.md の 11.1）。
// つながっていない間に送った命令は、mqtt.js が覚えておき、つながったときに送る
import type { MqttClient } from 'mqtt';
import type { VehicleCommands } from '../application/ports';
import { loggerFor } from '../../shared/outbound/logging';

const log = loggerFor('dispatch');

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
    }, 0);
  }

  cancelTask(vehicleId: string, taskId: string) {
    this.send(vehicleId, { action: 'CANCEL_TASK', taskId }, 1);
  }

  private send(vehicleId: string, command: object, qos: 0 | 1) {
    const topic = `agv/${vehicleId}/command`;
    this.client.publish(topic, JSON.stringify(command), { qos });
    log.info({ event: 'COMMAND_SENT', msg: `${topic} に命令を送った`, vehicleId, detail: { topic, command, qos } });
  }
}
