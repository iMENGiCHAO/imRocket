/**
 * 编译期 API 契约：preload 暴露的 AppApi 必须与 env.d.ts 中 Window.api 声明双向一致。
 * 任何一边新增/修改方法而另一边未同步，vue-tsc 在这里直接报错。
 */
import type { AppApi } from '../../preload/index'

export function assertPreloadMatchesWindow(a: AppApi): Window['api'] { return a }
export function assertWindowMatchesPreload(w: Window['api']): AppApi { return w }
