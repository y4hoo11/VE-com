// shared/mqttInbox.ts
// 車両からの MQTT のメッセージを受ける土台。コンテキストに属さない部分だけを持つ：
//   - つながる（再接続を含む）たびに、登録されたトピック（agv/+/<種類>）を購読する
//   - 届いたメッセージを JSON として読み、種類ごとに登録された受け取り口（各コンテキストの入口）に渡す
//   - **車両ごとに1列で**処理する（届いた順に処理する。ほかの車両の分は並行に走る。docs/architecture.md の 11.1）
// どの種類をどのコンテキストが受けるかは main/server.ts が登録する（shared からコンテキストを import しないため）。
// トピックの形は docs/agv_protocol.md 2-2〜2-9
import type { MqttClient } from 'mqtt';
import { KeyedSerialQueue } from './keyedSerialQueue';

/** 受け取り口。vehicleId はトピックの agv/{id}/… の id、message は JSON を読んだもの */
export type MqttReceiver = (vehicleId: string, message: Record<string, unknown>) => Promise<void>;

export class MqttInbox {
  private readonly receivers = new Map<string, MqttReceiver>();
  private readonly queue = new KeyedSerialQueue((e) => console.error('MQTTメッセージの処理エラー:', e));

  constructor(private readonly client: MqttClient) {}

  /** agv/+/<kind> のメッセージを受ける口を登録する（init の前に。登録した順に購読する） */
  on(kind: string, receiver: MqttReceiver) {
    this.receivers.set(kind, receiver);
  }

  private get topics() {
    return [...this.receivers.keys()].map((kind) => `agv/+/${kind}`);
  }

  init() {
    const subscribeTopics = () => {
      const topics = this.topics;
      this.client.subscribe(topics, undefined, (err: Error | null) => {
        if (!err) {
          console.log(`[MQTT] 購読開始: ${topics.join(', ')}`);
        } else {
          console.error('[MQTT] 購読エラー:', err);
        }
      });
    };
    // 接続（再接続を含む）のたびに購読する。起動直後の接続に失敗しても、つながった時点で必ず購読される
    this.client.on('connect', subscribeTopics);
    if (this.client.connected) subscribeTopics();

    this.client.on('message', (topic, payload) => {
      const parts = topic.split('/');
      const vehicleId = parts[1];
      const receiver = this.receivers.get(parts[parts.length - 1]);
      if (!receiver) return;
      // JSON として読むのも列の中で（壊れたメッセージは記録して捨て、そのあとの分は処理する）
      void this.queue.push(vehicleId, () => receiver(vehicleId, JSON.parse(payload.toString())));
    });
  }
}
