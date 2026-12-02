// ビルドの前に dist を消す（名前を変えたファイルの古い出力が残らないように）
import { rmSync } from 'node:fs';
rmSync(new URL('../dist', import.meta.url), { recursive: true, force: true });
