/* 站点分流快速添加纯函数门禁：URL/域名归一化、IP、去重、逻辑规则改策略
 * 运行: node tests/site-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

let sr
test.before(async () => {
  sr = await import('file://' + path.join(__dirname, '..', 'src', 'renderer', 'src', 'site-rules.ts'))
})

test('完整 URL 提取主域名并去掉 www 与路径', () => {
  const r = sr.parseSiteRules('https://www.YouTube.com/watch?v=abc#x\nhttp://sub.example.org:8080/a/b?q=1\n', 'PROXY')
  assert.deepEqual(r.rules, ['DOMAIN-SUFFIX,youtube.com,PROXY', 'DOMAIN-SUFFIX,sub.example.org,PROXY'])
  assert.equal(r.invalid.length, 0)
})

test('裸域名、通配前缀、端口、中文域名与多行去重', () => {
  const r = sr.parseSiteRules('*.openai.com\nchatgpt.com:443\nchinese.example.com\n例子.测试\nexample.com example.com', 'DIRECT')
  assert.deepEqual(r.rules, [
    'DOMAIN-SUFFIX,openai.com,DIRECT',
    'DOMAIN-SUFFIX,chatgpt.com,DIRECT',
    'DOMAIN-SUFFIX,chinese.example.com,DIRECT',
    'DOMAIN-SUFFIX,xn--fsqu00a.xn--0zwm56d,DIRECT',
    'DOMAIN-SUFFIX,example.com,DIRECT'
  ])
})

test('IP 地址生成 IP-CIDR /32 与 IPv6 /128', () => {
  const r = sr.parseSiteRules('1.1.1.1\nhttps://8.8.8.8/dns-query\n2400:3200::1', 'REJECT')
  assert.deepEqual(r.rules, ['IP-CIDR,1.1.1.1/32,REJECT', 'IP-CIDR,8.8.8.8/32,REJECT', 'IP-CIDR6,2400:3200::1/128,REJECT'])
})

test('拒绝无效内容并保留完整规则行', () => {
  const r = sr.parseSiteRules('# comment\nnot a domain\n---\nDOMAIN-SUFFIX,foo.com,PROXY\nMATCH,DIRECT', 'DIRECT')
  assert.deepEqual(r.rules, ['DOMAIN-SUFFIX,foo.com,PROXY', 'MATCH,DIRECT'])
  assert.deepEqual(r.invalid, ['not', 'a', 'domain', '---'])
})

test('目标策略应用与逗号分隔站点', () => {
  const r = sr.parseSiteRules('youtube.com, google.com；x.com', 'PROXY')
  assert.equal(r.rules.length, 3)
  assert.ok(r.rules.every((x) => x.endsWith(',PROXY')))
  assert.ok(sr.SITE_PRESETS.some((p) => p.name === 'Google' && p.domains.includes('youtube.com')))
})

test('读取与修改规则策略（保留 no-resolve 与逻辑规则括号内逗号）', () => {
  assert.equal(sr.ruleTargetOf('DOMAIN-SUFFIX,a.com,PROXY'), 'PROXY')
  assert.equal(sr.ruleTargetOf('IP-CIDR,1.1.1.1/32,DIRECT,no-resolve'), 'DIRECT')
  assert.equal(sr.retargetRule('IP-CIDR,1.1.1.1/32,DIRECT,no-resolve', 'REJECT'), 'IP-CIDR,1.1.1.1/32,REJECT,no-resolve')
  const logical = 'AND,((DOMAIN,a.com),(DST-PORT,443)),PROXY'
  assert.equal(sr.ruleTargetOf(logical), 'PROXY')
  assert.equal(sr.retargetRule(logical, 'DIRECT'), 'AND,((DOMAIN,a.com),(DST-PORT,443)),DIRECT')
  assert.equal(sr.retargetRule('DOMAIN-SUFFIX,a.com,REJECT,pre-matching', 'DIRECT'), 'DOMAIN-SUFFIX,a.com,DIRECT,pre-matching')
  assert.equal(sr.retargetRule('DOMAIN-SUFFIX,a.com,PROXY,extended-matching', 'DIRECT'), 'DOMAIN-SUFFIX,a.com,DIRECT,extended-matching')
  assert.equal(sr.retargetRule('MATCH,PROXY', 'DIRECT'), 'MATCH,DIRECT')
  assert.equal(sr.retargetRule('garbage', 'DIRECT'), null)
})
