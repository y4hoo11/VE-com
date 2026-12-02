// @ve-con/domain の入口。業務のルール（エンティティ・状態遷移・割り当ての決め方・承認の数など）をここから export する
// 中身は、作り直しで各コンテキストから移してくる（docs/architecture.md の 12章）
export const DOMAIN_PACKAGE = '@ve-con/domain';

// 運行管理（dispatch）
export * from './dispatch/task.js';
export * from './dispatch/vehicle.js';
export * from './dispatch/assignment.js';
export * from './dispatch/lifecycle.js';

// 安全（safety）
export * from './safety/emergency.js';

// 車両の状態監視（fleet-monitoring）
export * from './fleet-monitoring/vehicleCopy.js';
export * from './fleet-monitoring/vehicleRegistration.js';

// 遠隔操作（remote-operation）
export * from './remote-operation/manualDrive.js';
export * from './remote-operation/vehicleCommand.js';
