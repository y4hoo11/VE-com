// シナリオのテストの道具（docs/architecture.md の 16章）
export { setupScenario, eventually, type ScenarioWorld, type ScenarioOptions } from './scenario';
export { DevLog } from './devLog';
export { Api, ApiClient, TEST_PASSWORD, USER_NAMES, type RoleName, type ApiResponse } from './api';
export { Screen, type ScreenAck, type ScreenEvent } from './screen';
export { FakeVehicles, type CapturedCommand, type CapturedMap, type VehicleTopic } from './vehicles';
export { testDb, resetDb, givenVehicle, givenTask, givenSetting } from './db';
export { holdLock, lockRow, waitForLockWaiters, waitForStatementsDone, type HeldLock } from './locks';
