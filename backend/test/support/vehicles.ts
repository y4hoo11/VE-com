// 車両の代わりに、本物のブローカー（globalSetup.ts が立てた Mosquitto）につなぐ。
//   - 車両からのメッセージ（agv/{id}/telemetry・task・emergency・online・path・clearance・map）を publish する
//   - backend が車両へ送った命令（agv/{id}/command）と、使う地図（agv/config/map）を subscribe して捕まえる
// トピックとメッセージの形は docs/agv_protocol.md と backend/src/main/server.ts（MQTT の受信の登録）に合わせる
import mqtt, { type MqttClient } from 'mqtt';
import { inject, vi } from 'vitest';

/** 車両から backend へのトピック（main/server.ts で受信を登録している種類） */
export type VehicleTopic = 'telemetry' | 'emergency' | 'task' | 'path' | 'online' | 'clearance' | 'map';

export interface CapturedCommand {
  vehicleId: string;
  /** 例：{ action: 'CANCEL_TASK', taskId: 'X' } */
  payload: Record<string, unknown>;
}

export interface CapturedMap {
  mapId: string;
  /** ブローカーが覚えていた分（つないだときに届く）なら true。backend が今送った分なら false */
  retained: boolean;
}

/** backend が送ったマーカーの位置の一覧（agv/config/markers/<地図名>。MAP-073） */
export interface CapturedMarkers {
  mapId: string;
  revision: number;
  markers: Record<string, unknown>[];
  /** ブローカーが覚えていた分（つないだときに届く）なら true */
  retained: boolean;
}

/** backend が送った地点の一覧（agv/config/waypoints/<地図名>。MAP-052） */
export interface CapturedWaypoints {
  mapId: string;
  revision: number;
  waypoints: Record<string, unknown>[];
  retained: boolean;
}

/** backend が送った走行の設定（agv/config/driving。SETTINGS-064・108） */
export interface CapturedDriving {
  /** 最高速度 [m/s] */
  maxSpeed: number;
  /** 障害物検知で減速・停止を始める距離 [m] */
  obstacleDistance: number;
  retained: boolean;
}

export class FakeVehicles {
  /** backend が車両へ送った命令（届いた順） */
  readonly commands: CapturedCommand[] = [];
  /** backend が送った走行の設定（届いた順） */
  readonly drivings: CapturedDriving[] = [];
  /** backend が送った使う地図（届いた順） */
  readonly maps: CapturedMap[] = [];
  /** backend が送ったマーカーの位置の一覧（届いた順） */
  readonly markerLists: CapturedMarkers[] = [];
  readonly waypointLists: CapturedWaypoints[] = [];

  private constructor(private readonly client: MqttClient) {
    client.on('message', (topic, payload, packet) => {
      const parts = topic.split('/');
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(payload.toString());
      } catch {
        return;
      }
      if (topic === 'agv/config/map') this.maps.push({ mapId: String(body.mapId), retained: packet.retain });
      else if (topic === 'agv/config/driving') this.drivings.push({ maxSpeed: Number(body.max_speed), obstacleDistance: Number(body.obstacle_distance), retained: packet.retain });
      else if (topic.startsWith('agv/config/markers/'))
        this.markerLists.push({ mapId: String(body.mapId), revision: Number(body.revision), markers: body.markers as Record<string, unknown>[], retained: packet.retain });
      else if (topic.startsWith('agv/config/waypoints/'))
        this.waypointLists.push({ mapId: String(body.mapId), revision: Number(body.revision), waypoints: body.waypoints as Record<string, unknown>[], retained: packet.retain });
      else if (parts.length === 3 && parts[2] === 'command') this.commands.push({ vehicleId: parts[1], payload: body });
    });
  }

  static async connect(): Promise<FakeVehicles> {
    const client = await mqtt.connectAsync(inject('testMqttUrl'), {
      clientId: `scenario_vehicles_${Math.random().toString(16).slice(2, 8)}`,
      clean: true,
      reconnectPeriod: 0,
    });
    const vehicles = new FakeVehicles(client);
    await client.subscribeAsync(['agv/+/command', 'agv/config/map', 'agv/config/markers/+', 'agv/config/waypoints/+', 'agv/config/driving'], { qos: 1 });
    return vehicles;
  }

  /** 車両 {id} から、トピック agv/{id}/{topic} にメッセージを送る（届いたかは待たない。待つのは eventually で） */
  async publish(vehicleId: string, topic: VehicleTopic, message: Record<string, unknown>) {
    await this.client.publishAsync(`agv/${vehicleId}/${topic}`, JSON.stringify(message), { qos: 1 });
  }

  /** 形の壊れたメッセージ（JSON でないもの）をそのまま送る */
  async publishRaw(vehicleId: string, topic: VehicleTopic, raw: string) {
    await this.client.publishAsync(`agv/${vehicleId}/${topic}`, raw, { qos: 1 });
  }

  /** telemetry（docs/agv_protocol.md 2-2）。例：{ status: 'IDLE', battery: 80, x: 0, y: 0 } */
  telemetry(vehicleId: string, message: Record<string, unknown>) {
    return this.publish(vehicleId, 'telemetry', message);
  }

  /** タスクの進捗（2-4）。例：{ taskId: 'X', status: 'COMPLETED' } */
  taskProgress(vehicleId: string, message: { taskId: string; status: string } & Record<string, unknown>) {
    return this.publish(vehicleId, 'task', message);
  }

  /** 緊急停止の知らせ（2-3）。例：{ code: 'OBSTACLE', reason: '障害物' } */
  emergency(vehicleId: string, message: Record<string, unknown>) {
    return this.publish(vehicleId, 'emergency', message);
  }

  /** その車両に届いた命令 */
  commandsFor(vehicleId: string) {
    return this.commands.filter((c) => c.vehicleId === vehicleId).map((c) => c.payload);
  }

  /** 条件に合う命令が届くまで待って、それを返す */
  async waitForCommand(vehicleId: string, match: (payload: Record<string, unknown>) => boolean = () => true, timeout = 5000) {
    return vi.waitFor(
      () => {
        const found = this.commandsFor(vehicleId).find(match);
        if (!found) throw new Error(`車両 ${vehicleId} に条件に合う命令が届いていません。届いた命令: ${JSON.stringify(this.commandsFor(vehicleId))}`);
        return found;
      },
      { timeout, interval: 20 },
    );
  }

  /** 条件に合う「使う地図」が届くまで待って、それを返す */
  async waitForMap(match: (map: CapturedMap) => boolean, timeout = 5000) {
    return vi.waitFor(
      () => {
        const found = this.maps.find(match);
        if (!found) throw new Error(`条件に合う地図が届いていません。届いた地図: ${JSON.stringify(this.maps)}`);
        return found;
      },
      { timeout, interval: 20 },
    );
  }

  /** 条件に合うマーカーの位置の一覧が届くまで待って、それを返す */
  async waitForMarkers(match: (list: CapturedMarkers) => boolean, timeout = 5000) {
    return vi.waitFor(
      () => {
        const found = this.markerLists.find(match);
        if (!found) throw new Error(`条件に合うマーカーの位置の一覧が届いていません。届いたもの: ${JSON.stringify(this.markerLists)}`);
        return found;
      },
      { timeout, interval: 20 },
    );
  }

  async waitForWaypoints(match: (list: CapturedWaypoints) => boolean, timeout = 5000) {
    return vi.waitFor(
      () => {
        const found = this.waypointLists.find(match);
        if (!found) throw new Error(`条件に合う地点の一覧が届いていません。届いたもの: ${JSON.stringify(this.waypointLists)}`);
        return found;
      },
      { timeout, interval: 20 },
    );
  }

  /** 条件に合う走行の設定が届くまで待って、それを返す */
  async waitForDriving(match: (driving: CapturedDriving) => boolean, timeout = 5000) {
    return vi.waitFor(
      () => {
        const found = this.drivings.find(match);
        if (!found) throw new Error(`条件に合う走行の設定が届いていません。届いたもの: ${JSON.stringify(this.drivings)}`);
        return found;
      },
      { timeout, interval: 20 },
    );
  }

  /** 捕まえた命令と地図を忘れる（テストごと） */
  clear() {
    this.commands.length = 0;
    this.drivings.length = 0;
    this.maps.length = 0;
    this.markerLists.length = 0;
    this.waypointLists.length = 0;
  }

  async close() {
    await this.client.endAsync();
  }
}
