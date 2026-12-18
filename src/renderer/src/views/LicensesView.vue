<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { back } from '../state'
import Icon from '../components/Icon.vue'

interface LicenseInfo {
  version: string
  electron: string
  chrome: string
  node: string
  arch: string
  mihomo: string
  gpl: string
  notices: string
}

const info = ref<LicenseInfo | null>(null)
const loading = ref(true)
const sheet = ref<'gpl' | 'notices' | ''>('')

const components = [
  { name: 'mihomo', license: 'GPL-3.0', note: '代理内核，独立进程运行' },
  { name: 'Electron / Chromium', license: 'MIT / BSD', note: '桌面运行时' },
  { name: 'Vue', license: 'MIT', note: '界面框架' },
  { name: 'js-yaml', license: 'MIT', note: 'YAML 配置解析' },
  { name: 'node-forge', license: 'BSD-3-Clause', note: 'MITM 证书签发' },
  { name: 'jsQR', license: 'Apache-2.0', note: '二维码图片识别' },
  { name: 'qrcode-generator', license: 'MIT', note: '节点二维码生成' },
  { name: 'ws', license: 'MIT', note: '本地 WebSocket' }
]

onMounted(async () => {
  try { info.value = await window.api.licenses() } catch { info.value = null } finally { loading.value = false }
})

function openSheet(which: 'gpl' | 'notices') { sheet.value = which }
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="返回">
      <span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回
    </div>
    <div class="nav-title">开源许可</div>
    <div class="nav-right"></div>
  </div>

  <div class="section">
    <div class="section-header">本应用</div>
    <div class="group">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">梦火箭 imRocket</div>
          <div class="row-sub">MIT License · 不包含 Shadowrocket 代码或素材</div></div>
        <span class="row-value">{{ info?.version || '—' }}</span>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">运行环境</div>
          <div class="row-sub">Electron {{ info?.electron || '—' }} · Chromium {{ info?.chrome || '—' }}</div></div>
        <span class="row-value">{{ info?.arch || '—' }}</span>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">内核</div>
          <div class="row-sub">mihomo · GPL-3.0 · 独立进程</div></div>
        <span class="row-value">{{ info?.mihomo || '—' }}</span>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">第三方组件</div>
    <div class="group">
      <div v-for="c in components" :key="c.name" class="row no-icon">
        <div class="row-main"><div class="row-title">{{ c.name }}</div>
          <div class="row-sub">{{ c.note }}</div></div>
        <span class="row-value">{{ c.license }}</span>
      </div>
    </div>
    <div class="section-footer">分发本应用时需保留本页所列许可证与第三方声明。</div>
  </div>

  <div class="section">
    <div class="section-header">许可证全文</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openSheet('gpl')" aria-label="查看 GPL-3.0 全文">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">GPL-3.0</div>
          <div class="row-sub">mihomo 与 geo 数据的许可证</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openSheet('notices')" aria-label="查看第三方声明">
        <div class="icon blue"><Icon name="list" :size="18" /></div>
        <div class="row-main"><div class="row-title">第三方声明</div>
          <div class="row-sub">组件清单、来源与署名要求</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
    <div class="section-footer">mihomo 源码：github.com/MetaCubeX/mihomo（v1.19.35）。</div>
  </div>

  <div v-if="loading" class="empty">正在读取许可信息…</div>

  <div v-if="sheet" class="sr-sheet-mask" @click="sheet = ''">
    <div class="sr-sheet legal-sheet" @click.stop>
      <div class="sr-sheet-title">{{ sheet === 'gpl' ? 'GPL-3.0 全文' : '第三方声明' }}</div>
      <pre class="legal-text">{{ (sheet === 'gpl' ? info?.gpl : info?.notices) || '许可证文本缺失，请重新安装应用。' }}</pre>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn primary" @click="sheet = ''" aria-label="关闭许可证">关闭</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.legal-sheet { max-height: 82vh; display: flex; flex-direction: column; }
.legal-text {
  flex: 1;
  min-height: 120px;
  max-height: 58vh;
  overflow: auto;
  margin: 8px 18px 0;
  padding: 10px;
  border-radius: 10px;
  background: var(--fill);
  color: var(--secondary);
  font-size: 11px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>