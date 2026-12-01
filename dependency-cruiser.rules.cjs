// 依存の向きのルール（docs/architecture.md の 11章・11.2）。backend・frontend・packages/domain の .dependency-cruiser.cjs が読む。
// 今ある違反は、各ワークスペースの .dependency-cruiser-known-violations.json に登録してあり、新しい違反だけを止める。
// 違反の一覧は作り直しが進むたびに減らす（npm run depcruise:baseline で作り直す。増やしてはいけない）。
//
// 層のフォルダ（domain / application / inbound / outbound）は、層に分けるときに作る（docs/architecture.md の 12.0。今はコンテキストのフォルダと main/・shared/ だけ）。
// それまでは、原則のルールは対象のファイルが無いので何も止めない。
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
    name: 'application-not-to-outer',
    comment: 'application は入口・出口・起動を知らない。DB や通信のライブラリも直接使わない（ポートを通す）',
    severity: 'error',
    from: { path: '(^|/)application/' },
    to: { path: ['(^|/)(inbound|outbound|main)/', 'node_modules/(@prisma/client|mqtt|express|socket\\.io)(/|$)'] },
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
    comment: 'shared（全コンテキストの共通の土台）は、どのコンテキストの中にも依存しない。今の mqttService・socketService は仮置きなので既知の違反に入っている',
    severity: 'error',
    // パスは各ワークスペースの src からの位置で見る（shared の中に map/ などを作っても当たらないように）。frontend のコンテキストは features/ の下
    from: { path: '^src/shared/' },
    to: { path: '^src/(features/)?(dispatch|safety|fleet-monitoring|remote-operation|vehicle-control|settings|map|auth)/' },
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
    comment: '循環依存（今は mqttService ↔ socketService など）',
    severity: 'error',
    from: {},
    to: { circular: true },
  },
  {
    name: 'services-not-to-controllers',
    comment: 'controller（HTTP の入口）でないファイルが controller を import する逆向きの依存。コンテキストのフォルダへ移したので、ファイル名で見る（層に分けて inbound/ に入れたら application-not-to-outer が同じ役をするので消す）',
    severity: 'error',
    from: { pathNot: ['Controller\\.ts$', '(^|/)main/'] },
    to: { path: 'Controller\\.ts$' },
  },
];
