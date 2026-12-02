// shared/mqttInbox.ts
// 車両からの MQTT のメッセージを受ける土台。コンテキストに属さない部分だけを持つ：
//   - つながる（再接続を含む）たびに、登録されたトピック（agv/+/<種類>）を購読する
//   - 届いたメッセージを、届いたその場で JSON として読み、種類ごとに登録された受け取り口（各コンテキストの入口）に渡す
//   - 渡し方は種類ごとに選ぶ（docs/architecture.md の 11.1）：
//       immediate … 列に入れず、届いたらすぐ呼ぶ（同じ車両の前の分を待たない。緊急停止・障害物の距離・経路）
//       serial    … 車両ごとに1列で、届いた順に1つずつ呼ぶ（ほかの車両の分は並行に走る。1件ごとに時間切れがある）
//       latest    … serial と同じ列に入れるが、まだ始まっていない同じ種類の分は捨てて最新の1件だけ残す（定期報告）
//   - onArrival は、列に入れる前に、届いたその場で（届いた順に）呼ぶ。メモリだけを触る、待たない処理に使う
//   - discardsQueued の種類が届いたら、その車両の列でまだ始まっていない、その種類の分を捨てる
// どの種類をどのコンテキストが受けるかは main/server.ts が登録する（shared からコンテキストを import しないため）。
// トピックの形は docs/agv_protocol.md 2-2〜2-9
import type { MqttClient } from 'mqtt';
import { KeyedSerialQueue } from './keyedSerialQueue';

/** 受け取り口。vehicleId はトピックの agv/{id}/… の id、message は JSON を読んだもの */
export type MqttReceiver = (vehicleId: string, message: Record<string, unknown>) => Promise<void>;

export interface MqttRoute {
  receive: MqttReceiver;
  /** 渡し方（既定は serial） */
  mode?: 'immediate' | 'serial' | 'latest';
  /** 届いたその場で（列に入れる前に、届いた順に）呼ぶ。待たない処理だけ */
  onArrival?: (vehicleId: string, message: Record<string, unknown>) => void;
  /** これが届いたら、その車両の列でまだ始まっていない、これらの種類の分を捨てる */
  discardsQueued?: readonly string[];
}

const logError = (e: unknown) => console.error('MQTTメッセージの処理エラー:', e);

export class MqttInbox {
  private readonly routes = new Map<string, MqttRoute>();
  private readonly queue: KeyedSerialQueue;

  /** itemTimeoutMs：列の1件を待つ長さ [ms]。これを過ぎたら待たずに次へ進む */
  constructor(
    private readonly client: MqttClient,
    itemTimeoutMs = 10_000,
  ) {
    this.queue = new KeyedSerialQueue(logError, itemTimeoutMs);
  }

  /** agv/+/<kind> のメッセージを受ける口を登録する（init の前に。登録した順に購読する） */
  on(kind: string, route: MqttRoute) {
    this.routes.set(kind, route);
  }

  private get topics() {
    return [...this.routes.keys()].map((kind) => `agv/+/${kind}`);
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

    this.client.on('message', (topic, payload) => this.receive(topic, payload));
  }

  private receive(topic: string, payload: Buffer) {
    const parts = topic.split('/');
    const vehicleId = parts[1];
    const kind = parts[parts.length - 1];
    const route = this.routes.get(kind);
    if (!route) return;
    // 壊れたメッセージは記録して捨てる（そのあとの分は処理する）
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(payload.toString());
      route.onArrival?.(vehicleId, message);
    } catch (e) {
      logError(e);
      return;
    }
    for (const other of route.discardsQueued ?? []) this.queue.discard(vehicleId, other);

    const mode = route.mode ?? 'serial';
    if (mode === 'immediate') {
      // 列の外で、すぐ呼ぶ（受け取り口の最初の await までは、ここで同期に走る）
      try {
        route.receive(vehicleId, message).catch(logError);
      } catch (e) {
        logError(e);
      }
      return;
    }
    void this.queue.push(vehicleId, () => route.receive(vehicleId, message), { tag: kind, latest: mode === 'latest' });
  }
}
