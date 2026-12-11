// マーカーを発行する：印刷用のファイルを作り、端末にダウンロードする（MAP-093・094）。
// 文字は、端末のフォントで canvas に描き、JPEG にして PDF に貼る
import type { MarkerItem } from './markers';
import { buildMarkerSheetPdf, type RenderText } from './markerSheet';

/** 文字の画像の細かさ（1 mm あたりの画素。約 300 dpi） */
const PX_PER_MM = 12;

const renderText: RenderText = (text, box) => {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(box.w * PX_PER_MM);
  canvas.height = Math.round(box.h * PX_PER_MM);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('この端末では、印刷用のファイルを作れません');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // 枠に収まらなければ、字を小さくする
  let font = box.fontMm * PX_PER_MM;
  const family = '"Hiragino Sans", "Yu Gothic", "Meiryo", "Noto Sans JP", sans-serif';
  ctx.font = `bold ${font}px ${family}`;
  const width = ctx.measureText(text).width;
  if (width > canvas.width * 0.98) {
    font = (font * canvas.width * 0.98) / width;
    ctx.font = `bold ${font}px ${family}`;
  }
  ctx.fillStyle = '#000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2);
  const base64 = canvas.toDataURL('image/jpeg', 0.92).split(',')[1];
  const jpeg = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return { jpeg, widthPx: canvas.width, heightPx: canvas.height };
};

/** 1つ、またはまとめて発行する。ファイルの名前は、地図とマーカーの番号から決める */
export function downloadMarkerSheets(mapId: string, markers: readonly MarkerItem[]): void {
  const pdf = buildMarkerSheetPdf(mapId, markers, renderText);
  const name = markers.length === 1 ? `marker-${mapId}-${markers[0].id}.pdf` : `markers-${mapId}.pdf`;
  const url = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
