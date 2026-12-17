<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { toast, back } from '../state'
import Icon from '../components/Icon.vue'
import IosSelect from '../components/IosSelect.vue'
import IosCheck from '../components/IosCheck.vue'

const cfg = ref<any>({ urlRewrites: [], headerRewrites: [], bodyRewrites: [], mapLocals: [] })
const tab = ref<'url' | 'header' | 'body' | 'local'>('url')

// 表单
const uPattern = ref(''); const uType = ref<'302' | '307' | 'REJECT'>('302'); const uRepl = ref('')
const hDir = ref<'http-request' | 'http-response'>('http-request'); const hAction = ref<'header-del' | 'header-add' | 'header-replace' | 'header-replace-regex'>('header-add'); const hName = ref(''); const hValue = ref(''); const hPattern = ref('')
const bDir = ref<'http-request' | 'http-response'>('http-response'); const bPattern = ref(''); const bSearch = ref(''); const bRepl = ref(''); const bRegex = ref(false)
const mPattern = ref(''); const mType = ref<'text' | 'base64' | 'tiny-gif' | 'file'>('text'); const mData = ref('')

async function load() {
  try {
    const d: any = await window.api.rewriteGet()
    cfg.value = {
      urlRewrites: Array.isArray(d?.urlRewrites) ? d.urlRewrites : [],
      headerRewrites: Array.isArray(d?.headerRewrites) ? d.headerRewrites : [],
      bodyRewrites: Array.isArray(d?.bodyRewrites) ? d.bodyRewrites : [],
      mapLocals: Array.isArray(d?.mapLocals) ? d.mapLocals : []
    }
  } catch (e: any) { toast('读取失败：' + (e.message || e), true) }
}
async function save() {
  try { await window.api.rewriteSet(cfg.value); toast('重写规则已保存') }
  catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}
async function addUrl() {
  if (!uPattern.value.trim()) { toast('要填 URL 匹配表达式', true); return }
  cfg.value.urlRewrites.push({ id: 'ur' + Date.now(), type: uType.value, pattern: uPattern.value.trim(), replacement: uRepl.value.trim() })
  uPattern.value = ''; uRepl.value = ''
  await save()
}
async function addHeader() {
  if (!hName.value.trim()) { toast('要填头部字段名', true); return }
  cfg.value.headerRewrites.push({ id: 'hr' + Date.now(), direction: hDir.value, action: hAction.value, name: hName.value.trim(), value: hValue.value, pattern: hPattern.value.trim() })
  hName.value = ''; hValue.value = ''; hPattern.value = ''
  await save()
}
async function addBody() {
  if (!bSearch.value) { toast('要填要替换的内容', true); return }
  cfg.value.bodyRewrites.push({ id: 'br' + Date.now(), direction: bDir.value, pattern: bPattern.value.trim(), search: bSearch.value, replace: bRepl.value, isRegex: bRegex.value })
  bSearch.value = ''; bRepl.value = ''; bPattern.value = ''
  await save()
}
async function addLocal() {
  if (!mPattern.value.trim()) { toast('要填 URL 匹配表达式', true); return }
  cfg.value.mapLocals.push({ id: 'ml' + Date.now(), pattern: mPattern.value.trim(), type: mType.value, data: mData.value })
  mPattern.value = ''; mData.value = ''
  await save()
}
async function del(kind: string, id: string) {
  cfg.value[kind] = cfg.value[kind].filter((x: any) => x.id !== id)
  await save()
}
onMounted(load)
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">重写</div>
  </div>

  <div class="section">
    <div class="segmented">
      <button aria-label="操作" :class="{ active: tab === 'url' }" @click="tab = 'url'">URL</button>
      <button aria-label="操作" :class="{ active: tab === 'header' }" @click="tab = 'header'">头部</button>
      <button aria-label="操作" :class="{ active: tab === 'body' }" @click="tab = 'body'">正文</button>
      <button aria-label="操作" :class="{ active: tab === 'local' }" @click="tab = 'local'">本地映射</button>
    </div>
  </div>

  <template v-if="tab === 'url'">
    <div class="section">
      <div class="section-header">新增 URL 重写</div>
      <div class="field-box">
        <input class="field" v-model="uPattern" placeholder="URL 正则，如 ^https?://a.com/.*" />
        <IosSelect v-model="uType" label="重定向类型"><option value="302">302 重定向</option><option value="307">307 重定向</option><option value="REJECT">REJECT 拒绝</option></IosSelect>
        <input class="field" v-model="uRepl" placeholder="重定向目标 URL（REJECT 时留空）" />
      </div>
      <button class="btn primary" style="width:100%;margin-top:8px" @click="addUrl" aria-label="添加">添加</button>
    </div>
    <div class="section">
      <div class="section-header">URL 重写 ({{ cfg.urlRewrites.length }})</div>
      <div class="group">
        <div v-if="!cfg.urlRewrites.length" class="empty">还没有 URL 重写</div>
        <div v-for="r in cfg.urlRewrites" :key="r.id" class="row">
          <div class="row-main"><div class="row-title" style="word-break:break-all">{{ r.type }} · {{ r.pattern }}</div>
            <div class="row-sub" style="word-break:break-all">{{ r.replacement }}</div></div>
          <button aria-label="操作" class="btn btn-sm danger" @click="del('urlRewrites', r.id)">删除</button>
        </div>
      </div>
    </div>
  </template>

  <template v-else-if="tab === 'header'">
    <div class="section">
      <div class="section-header">新增头部重写</div>
      <div class="field-box">
        <IosSelect v-model="hDir" label="头部方向"><option value="http-request">请求头</option><option value="http-response">响应头</option></IosSelect>
        <IosSelect v-model="hAction" label="头部动作"><option value="header-add">添加</option><option value="header-replace">替换值</option><option value="header-replace-regex">正则替换</option><option value="header-del">删除</option></IosSelect>
        <input class="field" v-model="hName" placeholder="头部名，如 User-Agent" />
        <input class="field" v-model="hValue" placeholder="值 / 正则替换表达式" />
        <input class="field" v-model="hPattern" placeholder="URL 匹配表达式（留空=全部）" />
      </div>
      <button class="btn primary" style="width:100%;margin-top:8px" @click="addHeader" aria-label="添加">添加</button>
    </div>
    <div class="section">
      <div class="section-header">头部重写 ({{ cfg.headerRewrites.length }})</div>
      <div class="group">
        <div v-if="!cfg.headerRewrites.length" class="empty">还没有头部重写</div>
        <div v-for="r in cfg.headerRewrites" :key="r.id" class="row">
          <div class="row-main"><div class="row-title">{{ r.action }} · {{ r.name }}</div>
            <div class="row-sub" style="word-break:break-all">{{ r.direction }} · {{ r.value }}</div></div>
          <button aria-label="操作" class="btn btn-sm danger" @click="del('headerRewrites', r.id)">删除</button>
        </div>
      </div>
    </div>
  </template>

  <template v-else-if="tab === 'body'">
    <div class="section">
      <div class="section-header">新增正文重写</div>
      <div class="field-box">
        <IosSelect v-model="bDir" label="正文方向"><option value="http-request">请求体</option><option value="http-response">响应体</option></IosSelect>
        <input class="field" v-model="bPattern" placeholder="URL 匹配表达式（留空=全部）" />
        <input class="field" v-model="bSearch" placeholder="要替换的内容" />
        <input class="field" v-model="bRepl" placeholder="替换为" />
        <div class="ios-check-row"><IosCheck v-model="bRegex" label="正则模式" /><span>正则模式</span></div>
      </div>
      <button class="btn primary" style="width:100%;margin-top:8px" @click="addBody" aria-label="添加">添加</button>
    </div>
    <div class="section">
      <div class="section-header">正文重写 ({{ cfg.bodyRewrites.length }})</div>
      <div class="group">
        <div v-if="!cfg.bodyRewrites.length" class="empty">还没有正文重写</div>
        <div v-for="r in cfg.bodyRewrites" :key="r.id" class="row">
          <div class="row-main"><div class="row-title" style="word-break:break-all">{{ r.direction }} · {{ r.search }}</div>
            <div class="row-sub" style="word-break:break-all">→ {{ r.replace }}</div></div>
          <button aria-label="操作" class="btn btn-sm danger" @click="del('bodyRewrites', r.id)">删除</button>
        </div>
      </div>
    </div>
  </template>

  <template v-else>
    <div class="section">
      <div class="section-header">新增本地映射</div>
      <div class="field-box">
        <input class="field" v-model="mPattern" placeholder="URL 匹配表达式" />
        <IosSelect v-model="mType" label="本地映射类型"><option value="text">text 文本</option><option value="base64">base64</option><option value="tiny-gif">tiny-gif 1px GIF</option><option value="file">file 文件内容</option></IosSelect>
        <textarea class="field" v-model="mData" rows="3" placeholder="返回的数据"></textarea>
      </div>
      <button class="btn primary" style="width:100%;margin-top:8px" @click="addLocal" aria-label="添加">添加</button>
    </div>
    <div class="section">
      <div class="section-header">本地映射 ({{ cfg.mapLocals.length }})</div>
      <div class="group">
        <div v-if="!cfg.mapLocals.length" class="empty">还没有本地映射</div>
        <div v-for="r in cfg.mapLocals" :key="r.id" class="row">
          <div class="row-main"><div class="row-title" style="word-break:break-all">{{ r.type }} · {{ r.pattern }}</div>
            <div class="row-sub" style="word-break:break-all">{{ r.data }}</div></div>
          <button aria-label="操作" class="btn btn-sm danger" @click="del('mapLocals', r.id)">删除</button>
        </div>
      </div>
    </div>
  </template>
</template>
