// 車両の登録・編集で、運行管理システムに頼む前に端末の側で確かめる（spec/fleet-monitoring/vehicle-management.feature の FLEET-101）
// - 表示名とカメラの映像の場所は、運行管理システムと同じ決まり（packages/domain の readVehicleInput）で確かめる。
//   書き写すと、文字数などを片方だけ変えたときに食い違うため
// - 知らせる文は、運行管理システムが断るときの文（backend の fleet-monitoring/wording.ts の VEHICLE_REFUSALS）を写したもの。
//   どちらかの文を変えるときは、もう片方も一緒に変える（FLEET-062 でカメラの文を直すときも）
import { VEHICLE_NAME_MAX, readVehicleInput, type VehicleInputRefusal } from '@ve-con/domain';

const REFUSAL_TEXT: Record<Exclude<VehicleInputRefusal, 'INVALID_ID'>, string> = {
  INVALID_NAME: `表示名は1〜${VEHICLE_NAME_MAX}文字で入力してください`,
  INVALID_CAMERA_URL: 'カメラの URL は http:// か https:// で始まる形にしてください',
};

/** 表示名とカメラの映像の場所が決まりに合わなければ、知らせる文を返す。合えば null */
export function vehicleInputError(input: { name: string; cameraUrl: string; camera2Url: string }): string | null {
  const r = readVehicleInput(input);
  if (!('refusal' in r)) return null;
  return r.refusal === 'INVALID_ID' ? null : REFUSAL_TEXT[r.refusal];
}
