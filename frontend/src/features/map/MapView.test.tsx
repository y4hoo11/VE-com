// 地図でマーカーを選ぶ・選ぶのをやめる、置こうとしている地点を描く（端末の側。画面の操作なので仕様のシナリオは無い）。
// 末尾は、車両から届いた予定の経路を描く・消す（spec/fleet-monitoring/vehicle-reports.feature の FLEET-084・111）
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { api } from '../../shared/api/api';
import { socket } from '../../shared/api/socket';
import type { Vehicle } from '../../shared/store/data';
import { MAP, setMapWaypoints } from '../../shared/store/map';
import { S, endSession, startSession } from '../../shared/store/store';
import { MapView } from './MapView';

const MARKERS = [{ id: 0, mount: 'wall' as const, x: -13.5, y: 1.0, yawDeg: 90 }];

beforeAll(() => {
  // 表示中の地図（demo_map）には地点のファイルが無いので、運行管理システムが持つ地点を1つ入れておく（地点を押すテストのため）
  setMapWaypoints('demo_map', [{ name: 'Dock-A', x: 1, y: 2, thetaDeg: 0, aliases: [], charger: false }]);
  // jsdom は SVG の座標の変換を持たないので、押した位置の計算だけ形を合わせる
  Object.assign(SVGSVGElement.prototype, {
    createSVGPoint: () => ({ x: 0, y: 0, matrixTransform: () => ({ x: 0, y: 0 }) }),
    getScreenCTM: () => ({ a: 1, inverse: () => ({}) }),
  });
});

function renderMap(markerSel: number | null) {
  const onMarkerClick = vi.fn();
  const onMarkerBlur = vi.fn();
  const { container } = render(<MapView mapKey="wp" markers={MARKERS} markerSel={markerSel} onMarkerClick={onMarkerClick} onMarkerBlur={onMarkerBlur} />);
  const svg = container.querySelector('svg')!;
  /** 押して離す（離す位置を dx だけずらせる） */
  const click = (el: Element, dx = 0) => {
    fireEvent.pointerDown(el, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(svg, { clientX: 100 + dx, clientY: 100 });
  };
  return { svg, click, onMarkerClick, onMarkerBlur };
}

describe('マーカーを選んでいるとき', () => {
  test('地図の何もない所を押したら、選ぶのをやめる', () => {
    const { svg, click, onMarkerBlur } = renderMap(0);
    click(svg);
    expect(onMarkerBlur).toHaveBeenCalledTimes(1);
  });

  test('地点を押したら、選ぶのをやめる', () => {
    const { click, onMarkerBlur } = renderMap(0);
    click(document.querySelector('[data-wp]')!);
    expect(onMarkerBlur).toHaveBeenCalledTimes(1);
  });

  test('マーカーを押したら、そのマーカーを知らせ、選ぶのをやめない', () => {
    const { click, onMarkerClick, onMarkerBlur } = renderMap(0);
    click(screen.getByLabelText('マーカー 0'));
    expect(onMarkerClick).toHaveBeenCalledWith(0);
    expect(onMarkerBlur).not.toHaveBeenCalled();
  });

  test('押したまま動かした（地図を動かした）ときは、選ぶのをやめない', () => {
    const { svg, click, onMarkerBlur } = renderMap(0);
    click(svg, 30);
    expect(onMarkerBlur).not.toHaveBeenCalled();
  });
});

test('マーカーを選んでいないときは、何もない所を押しても知らせない', () => {
  const { svg, click, onMarkerBlur } = renderMap(null);
  click(svg);
  expect(onMarkerBlur).not.toHaveBeenCalled();
});

describe('地点を足している・直しているとき', () => {
  const drawn = (container: HTMLElement) => container.querySelector('[aria-label="置こうとしている地点"]');

  test('置く場所を選んだら、その場所に、欄に書いた名前を添えて描く', () => {
    const { container } = render(<MapView mapKey="wp" onPickPoint={() => undefined} waypointDraft={{ name: 'Dock-C', x: 1, y: 2, thetaDeg: 90, charger: false }} />);
    expect(drawn(container)).toHaveTextContent('Dock-C');
    expect(drawn(container)!.querySelectorAll('circle').length).toBeGreaterThan(0);
  });

  test('名前をまだ書いていなければ「新しい地点」と添える', () => {
    const { container } = render(<MapView mapKey="wp" onPickPoint={() => undefined} waypointDraft={{ name: '', x: 1, y: 2, charger: false }} />);
    expect(drawn(container)).toHaveTextContent('新しい地点');
  });

  test('置く場所をまだ選んでいなければ、何も描かない', () => {
    const { container } = render(<MapView mapKey="wp" onPickPoint={() => undefined} waypointDraft={{ name: 'Dock-C', charger: false }} />);
    expect(drawn(container)).toBeEmptyDOMElement();
  });
});

describe('予定の経路', () => {
  /** 運行管理システムから、画面へ「経路が届いた」と知らせが来たことにする（Socket.IO の vehicle:path） */
  const receivePath = (id: string, points: { x: number; y: number }[]) =>
    act(() => {
      for (const fn of socket.listeners('vehicle:path')) fn({ id, points, goal: points[points.length - 1] ?? null });
    });
  /** 地図の座標 [m] → 地図の絵の座標（MapView の geometry と同じ計算） */
  const onSvg = (x: number, y: number) => `${(x - MAP.originX) * 100},${(MAP.originY + MAP.height - y) * 100}`;
  const route = (container: HTMLElement) => container.querySelector('polyline');

  function openMap() {
    // ログインして、知らせを受け始める。運行管理システムへの問い合わせは、答えが返らないままにする（このテストでは使わない）
    vi.spyOn(api, 'get').mockImplementation(() => new Promise(() => undefined));
    startSession({ id: 'tanaka', username: 'tanaka', role: 'OPERATOR' }, () => undefined);
    S.view.path = true; // 表示の設定「予定の経路」（初めは ON）
    S.vehicles = [{ id: 'AGV-01', name: '1号機', x: -3, y: -0.8, theta: 0, status: 'RUNNING', online: true, mapId: null, paused: false, route: [], routeTotal: 0 } as unknown as Vehicle];
    return render(<MapView mapKey="main" />).container;
  }

  // openMap が変えた、ログイン中の利用者・表示の設定・車両を、テストごとに元に戻す
  const atStart = { user: S.user, path: S.view.path, vehicles: S.vehicles };
  afterEach(() => {
    endSession();
    vi.restoreAllMocks();
    S.user = atStart.user;
    S.view.path = atStart.path;
    S.vehicles = atStart.vehicles;
  });

  test('FLEET-084 車両から経路が届いたら、地図に、車両の今の位置からその経路を予定の経路として示す', () => {
    const container = openMap();
    expect(route(container)).toBeNull();

    receivePath('AGV-01', [
      { x: -1.5, y: 0 },
      { x: 2.25, y: 1 },
    ]);

    expect(route(container)).toHaveAttribute('points', [onSvg(-3, -0.8), onSvg(-1.5, 0), onSvg(2.25, 1)].join(' '));
  });

  test('FLEET-111 車両から、点の無い経路が届いたら、地図の予定の経路を消す', () => {
    const container = openMap();
    receivePath('AGV-01', [{ x: 2.25, y: 1 }]);
    expect(route(container)).not.toBeNull();

    receivePath('AGV-01', []);

    expect(route(container)).toBeNull();
  });
});
