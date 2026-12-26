/**
 * 全局默认值单一来源（SSOT, v1.7.2）
 *
 * 背景：审查发现同样的字面量在多个文件重复出现（延迟测试 URL 15 处、默认 UA 7 处），
 * 任何一处改动容易忘掉其它处。这里集中定义，其它模块引用同一常量。
 */
export const DEFAULT_DELAY_TEST_URL = 'https://www.gstatic.com/generate_204'
export const DEFAULT_SUB_USER_AGENT = 'clash-verge/1.6.6'
/** 默认 mixed 端口（mihomo 惯例 7890，本项目历史默认 7897） */
export const DEFAULT_MIXED_PORT = 7897
/** 默认 clash 控制端口 */
export const DEFAULT_CONTROLLER_PORT = 9090
/** MITM 默认端口 */
export const DEFAULT_MITM_PORT = 7898
