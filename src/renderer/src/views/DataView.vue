<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { S, toast, fmtBytes, go, switchTab } from '../state'
import Icon from '../components/Icon.vue'

const exporting = ref(false)

async function shareAll() {
  try {
    const r = await window.api.shareAllNodes()
    if (!r?.ok || !r.count) { toast('没有可分享的节点', true); return }
    await navigator.clipboard.writeText(r.text)
    toast('已复制 ' + r.count + ' 条分享链接')
  } catch (e: any) { toast('导出失败：' + (e.message || e), true) }
}
let offMem: any = null

onMounted(async () => {
  // 统计兜底：拉一次真实值（WebSocket 推送可能还没到）
  try { const s = await window.api.stats(); Object.assign(S.traffic, s) } catch {}
  // 内存实时
  offMem = window.api.onMemory((m: any) => { S.traffic.memory = m.inuse || 0 })
})
onBeforeUnmount(() => { if (offMem) offMem() })
const confirmDelete = ref(false)

async function patch(p: any) {
  try { S.settings = await window.api.setSettings(p) } catch { toast('保存失败', true) }
}

async function exportNodes() {
  exporting.value = true
  try {
    const r = await window.api.exportNodes()
    toast('已导出 ' + r.count + ' 个节点')
  } catch (e: any) { toast('导出失败：' + (e.message || e), true) }
  exporting.value = false
}

async function deleteAll() {
  if (!confirmDelete.value) { confirmDelete.value = true; return }
  try {
    const r = await window.api.deleteAllNodes()
    confirmDelete.value = false
    toast('已删除所有节点，当前 ' + r.proxyCount + ' 个节点')
  } catch (e: any) { toast('删除失败：' + (e.message || e), true) }
}
</script>

<template>
  <div class="navbar">
    <div class="nav-left"></div>
    <div class="nav-title">数据</div>
    <div class="nav-right"></div>
  </div>

  <div class="section">
    <div class="section-header">DNS 查询</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="globe" :size="18" /></div>
        <div class="row-main"><div class="row-title">记录 DNS 查询</div>
          <div class="row-sub">解析结果 / 耗时 / 使用的 DNS 服务器</div></div>
        <button class="ios-switch" :class="{ on: !!S.settings?.dnsLog }" @click="patch({ dnsLog: !S.settings.dnsLog })" aria-label="DNS 日志记录开关"></button>
      </div>

    </div>
  </div>

  <div class="section" style="margin-top:14px">
    <div class="section-header">高级工具</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('mitm')" aria-label="row clickable">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main"><div class="row-title">HTTPS 解密（MITM）</div>
          <div class="row-sub">证书 · 解密主机名 · 解密记录</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('rewrite')" aria-label="row clickable">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">URL / 头部 / 正文重写</div>
          <div class="row-sub">重定向 · 改请求头 · 改响应体 · 本地映射</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('hosts')" aria-label="row clickable">
        <div class="icon blue"><Icon name="globe" :size="18" /></div>
        <div class="row-main"><div class="row-title">Hosts 自定义解析</div>
          <div class="row-sub">域名 → IP 映射（热重载）</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('scripts')" aria-label="row clickable">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">脚本引擎</div>
          <div class="row-sub">JavaScript · http-request / http-response / rule</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('modules')" aria-label="row clickable">
        <div class="icon blue"><Icon name="cube" :size="18" /></div>
        <div class="row-main"><div class="row-title">模块（Module）</div>
          <div class="row-sub">MITM / 规则 / 重写 / 脚本 打包</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 日志 -->
  <div class="section">
    <div class="section-header">日志</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">自动删除</div>
          <div class="row-sub">内核退出时清空日志</div></div>
        <button class="ios-switch" :class="{ on: S.settings?.autoClearLogs }" @click="patch({ autoClearLogs: !S.settings.autoClearLogs })" aria-label="自动清理日志"></button>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('logs')" aria-label="row clickable">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">代理</div>
          <div class="row-sub">内核运行日志（实时）</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('conns')" aria-label="row clickable">
        <div class="icon blue"><Icon name="link" :size="18" /></div>
        <div class="row-main"><div class="row-title">连接</div>
          <div class="row-sub">当前 {{ S.conns.length }} 条活动连接</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 服务器节点 -->
  <div class="section">
    <div class="section-header">服务器节点</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="server" :size="18" /></div>
        <div class="row-main"><div class="row-title">覆盖现有</div>
          <div class="row-sub">更新订阅时覆盖同名订阅内容</div></div>
        <button class="ios-switch" :class="{ on: S.settings?.overwriteExisting }" @click="patch({ overwriteExisting: !S.settings.overwriteExisting })" aria-label="覆盖同名订阅"></button>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="nodes" :size="18" /></div>
        <div class="row-main"><div class="row-title">自动重命名</div>
          <div class="row-sub">重复节点名自动加后缀</div></div>
        <button class="ios-switch" :class="{ on: S.settings?.autoRename }" @click="patch({ autoRename: !S.settings.autoRename })" aria-label="自动重命名节点"></button>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('nodes')" aria-label="row clickable">
        <div class="icon blue"><Icon name="arrow-up-right" :size="18" /></div>
        <div class="row-main"><div class="row-title">导入节点...</div>
          <div class="row-sub">查看全部节点 · 搜索 · 排序</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="exportNodes" aria-label="row clickable">
        <div class="icon blue"><Icon name="arrow-up-right" :size="18" /></div>
        <div class="row-main"><div class="row-title">导出节点</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="deleteAll" aria-label="row clickable">
        <div class="icon" style="background: var(--card);color:var(--red)"><Icon name="trash" :size="20" /></div>
        <div class="row-main"><div class="row-title">{{ confirmDelete ? '再点一次确认删除所有节点' : '删除所有节点' }}</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 统计 -->
  <div class="section">
    <div class="section-header">统计</div>
    <div class="group">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">累计上传</div></div>
        <span class="row-value">{{ fmtBytes(S.traffic.upTotal) }}</span>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">累计下载</div></div>
        <span class="row-value">{{ fmtBytes(S.traffic.downTotal) }}</span>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">活动连接</div></div>
        <span class="row-value">{{ S.traffic.connections || 0 }}</span>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">内存占用</div></div>
        <span class="row-value">{{ fmtBytes(S.traffic.memory || 0) }}</span>
      </div>
    </div>
  </div>
</template>
