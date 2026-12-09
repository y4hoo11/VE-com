import { describe, expect, test } from 'vitest';
import { vehicleInputError } from './vehicleInput';

const ok = { name: '5号機', cameraUrl: '', camera2Url: '' };
const NAME_TEXT = '表示名は1〜50文字で入力してください';
const CAMERA_TEXT = 'カメラの URL は http:// か https:// で始まる形にしてください';

describe('FLEET-101: 端末の側で、表示名が空・51文字、カメラの映像の場所の形が違うなら、運行管理システムと同じ文で知らせて登録させない', () => {
  test.each([
    ['表示名が空', { ...ok, name: '' }, NAME_TEXT],
    ['表示名が空白だけ', { ...ok, name: '   ' }, NAME_TEXT],
    ['表示名が51文字', { ...ok, name: 'あ'.repeat(51) }, NAME_TEXT],
    ['1つ目のカメラの映像の場所が camera.local', { ...ok, cameraUrl: 'camera.local' }, CAMERA_TEXT],
    ['2つ目のカメラの映像の場所が http:// で始まる301文字', { ...ok, camera2Url: 'http://' + 'a'.repeat(294) }, CAMERA_TEXT],
  ])('%s なら知らせる', (_label, input, text) => {
    expect(vehicleInputError(input)).toBe(text);
  });

  test.each([
    ['表示名が50文字（前後の空白は数えない）', { ...ok, name: ` ${'あ'.repeat(50)} ` }],
    ['カメラの映像の場所が空', ok],
    ['カメラの映像の場所が http:// で始まる300文字', { ...ok, cameraUrl: 'http://' + 'a'.repeat(293) }],
    ['カメラの映像の場所が https:// で始まる', { ...ok, camera2Url: 'https://agv-pi.local:8091/' }],
  ])('%s なら通す', (_label, input) => {
    expect(vehicleInputError(input)).toBeNull();
  });
});
