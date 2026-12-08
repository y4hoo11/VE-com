// 依存の向きのルール（docs/architecture.md の 11章・11.2）。backend・frontend・packages/domain の .dependency-cruiser.cjs が読む。
// 今ある違反は、各ワークスペースの .dependency-cruiser-known-violations.json に登録してあり、新しい違反だけを止める。
// 違反の一覧は作り直しが進むたびに減らす（npm run depcruise:baseline で作り直す。増やしてはいけない）。
//
// 層のフォルダ（domain / application / inbound / outbound）：backend は全部のコンテキストを層に分けた（docs/architecture.md の 12章）。frontend はまだ（features の model・ui）。
module.exports = [
  // ---- 原則のルール（architecture 11章・11.2）----
  {
    name: 'domain-depends-on-nothing',
    comment: 'domain は何にも依存しない（DB・通信・画面・時計・ファイル・ライブラリに触らない）',
    severity: 'error',
    from: { path: '(^|/)domain/' },
    to: { pathNot: '(^|/)domain/' },
  },
  {
    name: 'application-only-to-allowed',
    comment:
      'application から行ってよい先は、domain（@ve-con/domain）・同じコンテキストの application・shared/application だけ。' +
      'それ以外（入口・出口・起動・ほかのコンテキスト・DB や通信のライブラリ・Node の組み込み）は全部止める（ポートを通す）',
    severity: 'error',
    from: { path: '^src/([^/]+)/application/' },
    to: { pathNot: ['^src/$1/application/', '^src/shared/application/', '^@ve-con/domain$', '(^|/)node_modules/@ve-con/domain/', '(^|/)packages/domain/'] },
  },
  {
    name: 'inner-not-to-contracts',
    comment: 'domain と application は contracts（MQTT の形）を知らない。入口で domain の型に直す',
    severity: 'error',
    from: { path: '(^|/)(domain|application)/' },
    to: { path: '(^|/)contracts(/|$)' },
  },
  {
    name: 'inner-not-to-ui',
    comment: '内側は外側（入口・出口）に依存しない',
    severity: 'error',
    from: { path: '(^|/)(domain|application)/' },
    to: { path: '(^|/)(inbound|outbound)/' },
  },
  // ---- コンテキストどうしのルール（architecture 11.2）----
  // どのコンテキストがどれを使ってよいかは、層に分けるときに決めて、ここに足す。今は決まっているものだけ
  {
    name: 'shared-not-to-contexts',
    comment: 'shared（全コンテキストの共通の土台）は、どのコンテキストの中にも依存しない。（前の mqttService・socketService は、MQTT の受信と Socket.IO のサーバーだけを残して各コンテキストへ分けた）',
    severity: 'error',
    // パスは各ワークスペースの src からの位置で見る（shared の中に map/ などを作っても当たらないように）。frontend のコンテキストは features/ の下
    from: { path: '^src/shared/' },
    to: { path: '^src/(features/)?(dispatch|safety|fleet-monitoring|remote-operation|vehicle-control|settings|map|auth)/' },
  },
  {
    name: 'log-only-own-context',
    comment:
      '開発者向けの記録の口は、自分のコンテキストの log.ts から取る（ほかのコンテキストの名前で記録しない。docs/architecture.md の 11.5）。' +
      '組み立て役の main は、各コンテキストの log.ts を application に渡すので除く',
    severity: 'error',
    from: { path: '^src/([^/]+)/', pathNot: '^src/main/' },
    to: { path: '^src/[^/]+/log\\.ts$', pathNot: '^src/$1/log\\.ts$' },
  },
  {
    name: 'context-log-via-log-ts',
    comment: 'コンテキストの中では、記録の書き先（loggerFor）を直接使わず、log.ts を通す（コンテキストの名前を書くのは log.ts の1か所だけにする）',
    severity: 'error',
    from: { path: '^src/(auth|dispatch|fleet-monitoring|map|remote-operation|safety|settings)/', pathNot: '^src/[^/]+/log\\.ts$' },
    to: { path: '^src/shared/outbound/logging\\.ts$' },
  },
  {
    name: 'features-not-to-app',
    comment: 'frontend の features は、組み立て役の app/ に依存しない',
    severity: 'error',
    from: { path: '^src/features/' },
    to: { path: '^src/app/' },
  },
  // ---- 今のコードで見つかっている問題（architecture 11.2）----
  {
    name: 'no-circular',
    comment: '循環依存',
    severity: 'error',
    from: {},
    to: { circular: true },
  },
];
