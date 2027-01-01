// Pinned columbus-5 assets and venues shared with the deployment preflight.
export const tokens = {
  cLUNC: 'terra1437qslye72t7qmmahn4t5chz50r8a62g45phwkquwpyu2l62u6ksqssgdg',
  cUSTC: 'terra1nap4dxh9tv35v0ynd9m4k6zt6c0dq6weszc4j5m564kjls56hu7qcr56ch',
  UST1: 'terra1f0eqgy9w7e5e7up97vjudqwx38tesf8ylx75x2lv3nwm0clry0pqmgfy72',
  SpaceUSD: 'terra1cvd5cgrs8rrl96hte34n57497u5f9cwuv3e6ztxgetkx4uzmcdyswv79zl',
  SRT: 'terra1q9fl6sug6pgyh7x6gaka5kf0f6glshlvuej8wf9ufd5jp0fje2xssunduh',
};
export const srtPair = 'terra1vle72pqusk48cqsj56nk3dfs3akat9mq7arxue7vh7wjg8qaem7s30qg3p';
export const srtLp = 'terra1r6zw85pxxtjr62vp0uuxuj63q7jre53gu8zf8wml6xs8yyv2uzxq326ud9';
export const cl8yRouter = 'terra1e7s0h9ftxakwca5gxspyt4haeuaqxds6swr08ul3tsepq7el924sprrsrw';
export const nativeTaxBps = 150;
export const terraportRouter = 'terra1vrqd7fkchyc7wjumn8fxly88z7kath4djjls3yc5th5g76f3543salu48s';
export const cl8yPools = [
  'terra15rl8g308yzzt5kxu4skgwlahrvm8adyv0s2cupsmvte0akgs2ttsszau38',
  'terra1ceprjsxp86ggftf5e38wwt34l83e5gq7penkdnv4wsatkwcs8v6qccw55f',
  'terra1xx5t5em3aza3lst0s5yc7rjgx9psapa3345v2vzfqkrprhw3vv6q3hahxy',
];
export const cl8yPath = ['cLUNC', 'cUSTC', 'UST1', 'SpaceUSD'];
export const routeMessages = Object.fromEntries([
  ...cl8yPath.slice(0, -1).map((symbol, index) => [symbol, { set_route_venue: {
    token: tokens[symbol], path: cl8yPath.slice(index).map(asset => tokens[asset]),
    venue: { cl8y_pairs: { pairs: cl8yPools.slice(index) } },
  } }]),
  ['SRT', { set_route_venue: { token: tokens.SRT, path: [tokens.SRT, tokens.SpaceUSD],
    venue: { terraport_via_lunc: { router: terraportRouter, native_tax_bps: nativeTaxBps } },
  } }],
]);
