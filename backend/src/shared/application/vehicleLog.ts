// shared/application/vehicleLog.ts
// 車両の記録（DB の vehicle_logs。画面のお知らせ・記録の一覧に出る）を書く口。どのコンテキストも車両の記録を書くので shared に置く。
// 実装は shared/outbound/prismaVehicleLogWriter.ts。何を書くか（文）は各コンテキストが決める（今は各コンテキストの wording.ts）
export type VehicleLogLevel = 'INFO' | 'WARN' | 'ERROR';

/** 書く記録 */
export interface VehicleLogEntry {
  vehicleId: string;
  level: VehicleLogLevel;
  message: string;
  /** 技術の詳細（車両から届いたメッセージなど）。無ければ書かない */
  details?: Record<string, unknown>;
}

/** 書いた記録（画面に新着として知らせる） */
export interface WrittenVehicleLog extends VehicleLogEntry {
  id: string;
  timestamp: Date;
}

/** DB に書くだけ（画面への知らせは、書いたあとにイベントで送る） */
export interface VehicleLogWriter {
  write(entry: VehicleLogEntry): Promise<WrittenVehicleLog>;
}
