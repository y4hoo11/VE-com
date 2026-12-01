// main/app.ts
// 本番の起動。組み立ては server.ts（シナリオのテストも同じものを使う）
import { startBackend } from './server';

const { httpServer } = startBackend();

const PORT = process.env.PORT || 3001;

httpServer.listen(PORT, () => {
  console.log(`=================================`);
  console.log(` 配車サーバが起動しました`);
  console.log(` URL: http://localhost:${PORT}`);
  console.log(` API: http://localhost:${PORT}/api`);
  console.log(`=================================`);
});
