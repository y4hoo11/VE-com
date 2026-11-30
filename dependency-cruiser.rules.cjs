// 依存の向きのルール（docs/architecture.md の 11章・11.2）。backend と frontend の .dependency-cruiser.cjs が読む。
// 今ある違反は、各ワークスペースの .dependency-cruiser-known-violations.json に登録してあり、新しい違反だけを止める。
// 違反の一覧は作り直しが進むたびに減らす（npm run depcruise:baseline で作り直す。増やしてはいけない）。
//
// 層のフォルダ（domain / application / inbound / outbound / main）は、段階3で作る。
// それまでは、原則のルールは対象のファイルが無いので何も止めない。
module.exports = [
  // ---- 原則のルール（plan 2章の原則5、architecture 11章）----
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
    comment: 'services が controllers を import する逆向きの依存',
    severity: 'error',
    from: { path: '^src/services/' },
    to: { path: '^src/controllers/' },
  },
];
