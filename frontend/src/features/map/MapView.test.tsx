// 地図でマーカーを選ぶ・選ぶのをやめる、置こうとしている地点を描く（端末の側。画面の操作なので仕様のシナリオは無い）
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { setMapWaypoints } from '../../shared/store/map';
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
