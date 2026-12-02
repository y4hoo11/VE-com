import { describe, expect, test } from 'vitest';
import { isValidVehicleId, normalizeVehicleId, readCameraUrl, readVehicleInput, readVehicleName } from './vehicleRegistration.js';

describe('車両の登録・編集の値', () => {
  test('ID は前後の空白を取って大文字にし、AGV-数字2桁だけ', () => {
    expect(normalizeVehicleId(' agv-05 ')).toBe('AGV-05');
    expect(normalizeVehicleId(5)).toBe('');
    expect(isValidVehicleId('AGV-05')).toBe(true);
    expect(isValidVehicleId('AGV-5')).toBe(false);
    expect(isValidVehicleId('AGV-005')).toBe(false);
    expect(isValidVehicleId('XAGV-05')).toBe(false);
  });

  test('表示名は1〜50文字', () => {
    expect(readVehicleName(' 5号機 ')).toBe('5号機');
    expect(readVehicleName('あ'.repeat(50))).toBe('あ'.repeat(50));
    expect(readVehicleName('あ'.repeat(51))).toBeNull();
    expect(readVehicleName('  ')).toBeNull();
    expect(readVehicleName(null)).toBeNull();
  });

  test('カメラの URL：送られていない・空欄・http(s)・形が違う', () => {
    expect(readCameraUrl(undefined)).toBeUndefined();
    expect(readCameraUrl(null)).toBeNull();
    expect(readCameraUrl(' ')).toBeNull();
    expect(readCameraUrl(' https://cam/1 ')).toBe('https://cam/1');
    expect(readCameraUrl('HTTP://cam')).toBe('HTTP://cam');
    expect(readCameraUrl('ftp://cam')).toBe(false);
    expect(readCameraUrl('http://a b')).toBe(false);
    expect(readCameraUrl(`http://${'a'.repeat(293)}`)).toBe(`http://${'a'.repeat(293)}`);
    expect(readCameraUrl(`http://${'a'.repeat(294)}`)).toBe(false);
    expect(readCameraUrl(3)).toBe(false);
  });

  test('表示名 → カメラの順に確かめる', () => {
    expect(readVehicleInput({ name: '', cameraUrl: 'bad' })).toEqual({ refusal: 'INVALID_NAME' });
    expect(readVehicleInput({ name: 'x', camera2Url: 'bad' })).toEqual({ refusal: 'INVALID_CAMERA_URL' });
    expect(readVehicleInput({ name: 'x', cameraUrl: null })).toEqual({ name: 'x', cameraUrl: null, camera2Url: undefined });
  });
});
