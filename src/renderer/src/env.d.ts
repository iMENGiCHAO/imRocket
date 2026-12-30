export {}

declare global {
  interface Window {
    api: {
      coreStatus: (light?: boolean) => Promise<any>
      selectKernel: (kind: string) => Promise<any>
  coreRestart: () => Promise<boolean>
      coreStart: () => Promise<boolean>
      coreStop: () => Promise<boolean>
      getSettings: () => Promise<any>
      setSettings: (patch: Record<string, unknown>) => Promise<any>
      applySettings: () => Promise<boolean>
      resetSettings: () => Promise<boolean>
      listSubs: () => Promise<any[]>
      subNodes: () => Promise<Record<string, any[]>>
      addSub: (p: { name?: string; url?: string; content?: string }) => Promise<any>
      refreshSub: (id: string) => Promise<any>
      updateAllSubs: (via?: 'auto' | 'proxy' | 'direct') => Promise<any>
      freePoolStatus: () => Promise<any>
      freePoolRefresh: (opts?: { maxDelayMs?: number; probe?: boolean }) => Promise<any>
      freeSources: () => Promise<any>
      freeSaveSources: (payload: { sources?: any[]; maxDelayMs?: number }) => Promise<any>
      freeResetSources: () => Promise<any>
      freeTestSource: (url: string) => Promise<any>
      removeSub: (id: string) => Promise<any>
      updateSubMeta: (p: { id: string; name?: string; url?: string; userAgent?: string; headers?: Record<string, string> }) => Promise<any>
      reorderSubs: (ids: string[]) => Promise<any>
      setSubFilter: (p: { id: string; filter?: string }) => Promise<any>
      listProxies: () => Promise<any>
      selectProxy: (group: string, name: string) => Promise<any>
      pinNode: (name?: string) => Promise<any>
      unpinNode: () => Promise<any>
      testDelay: (name: string, method?: 'CONNECT' | 'TCP' | 'ICMP') => Promise<any>
      proxyProviders: () => Promise<any>
      getCustomGroups: () => Promise<any[]>
      addGroup: (g: any) => Promise<any>
      removeGroup: (id: string) => Promise<any>
      selectGroup: (group: string, name: string) => Promise<any>
      testGroup: (group: string) => Promise<any>
      autoBestAll: () => Promise<any>
      applyScene: (id: string) => Promise<any>
      setMode: (mode: string) => Promise<any>
      netScenesState: () => Promise<any>
      saveNetScene: (input: any) => Promise<any>
      refreshNetScenes: () => Promise<any>
      onNetScene: (cb: (d: any) => void) => () => void
      setSysProxy: (on: boolean) => Promise<any>
      getSysProxy: () => Promise<boolean>
      inspectSysProxy: () => Promise<any>
      takeoverSysProxy: () => Promise<any>
      detectProxy: () => Promise<any>
      lanAddresses: () => Promise<any>
      connections: () => Promise<any>
      closeConnection: (id: string) => Promise<any>
      closeAllConnections: () => Promise<any>
      listRules: () => Promise<any>
      getCustomRules: () => Promise<string[]>
      exportRules: (format?: 'list' | 'yaml', path?: string) => Promise<any>
      importRules: (path?: string) => Promise<any>
      setCustomRules: (rules: string[]) => Promise<any>
      getDns: () => Promise<any>
      setDns: (dns: any) => Promise<any>
      setTun: (enable: boolean, stack?: string) => Promise<any>
      tunStatus: () => Promise<any>
      listRuleProviders: () => Promise<any>
      addRuleProvider: (p: any) => Promise<any>
      removeRuleProvider: (name: string) => Promise<any>
      updateRuleProvider: (name: string) => Promise<any>
      previewRuleProvider: (name: string) => Promise<any>
      checkCoreUpdate: () => Promise<any>
  updateCore: () => Promise<any>
  coreUpdateStatus: () => Promise<any>
  featureStatus: (kind: string) => Promise<any>
  rollbackCore: () => Promise<any>
  appVersion: () => Promise<any>
      setWideWindow: (on: boolean) => Promise<any>
      closeWindow: () => Promise<any>
      diagExport: () => Promise<any>
      soakStats: () => Promise<any>
      backupExport: (target?: string | { path?: string; password?: string }) => Promise<any>
      backupImport: (req?: { path?: string; confirm?: boolean; password?: string }) => Promise<any>
      webdavConfig: () => Promise<{ url: string; user: string; pass: string }>
      webdavSetConfig: (cfg: { url?: string; user?: string; pass?: string }) => Promise<any>
      webdavTest: (cfg: { url?: string; user?: string; pass?: string }) => Promise<any>
      webdavUpload: (req: { url?: string; user?: string; pass?: string; password?: string }) => Promise<any>
      webdavDownload: (cfg: { url?: string; user?: string; pass?: string }) => Promise<any>
      rollbackInfo: () => Promise<any>
      rollbackUpdate: () => Promise<any>
      onMenu: (cb: (action: string) => void) => () => void
  reportError: (payload: { message?: string; stack?: string; source?: string }) => Promise<any>
  uiReady: () => void
  crashLog: (maxLines?: number) => Promise<{ path: string; lines: string[] }>
  licenses: () => Promise<{ version: string; electron: string; chrome: string; node: string; arch: string; mihomo: string; gpl: string; notices: string }>
  checkUpdate: (feedUrl?: string) => Promise<any>
  downloadUpdate: (feedUrl?: string) => Promise<any>
  installUpdate: (file?: string) => Promise<any>
  getActivity: () => Promise<any>
  clearActivity: () => Promise<any>
      getLogs: () => Promise<string[]>
      getDnsLogs: () => Promise<any[]>
      queryDns: (domain: string) => Promise<any>
      clearDnsLogs: () => Promise<any>
      clearLogs: () => Promise<any>
      getAutoStart: () => Promise<{ enabled: boolean; status: string; message: string }>
      setAutoStart: (on: boolean) => Promise<{ enabled: boolean; status: string; message: string }>
      openLoginItemsSettings: () => Promise<boolean>
      traffic: () => Promise<any>
      exportNodes: () => Promise<any>
  shareNode: (name: string) => Promise<any>
  getNodeDetail: (name: string) => Promise<any>
  shareAllNodes: () => Promise<any>
  importConfig: (content: string) => Promise<any>
  pickConfigFile: () => Promise<any>
  pickQrImage: (filePath?: string) => Promise<any>
      deleteAllNodes: () => Promise<any>
      duplicateNode: (name: string) => Promise<any>
      updateNode: (p: { name: string; patch: Record<string, any> }) => Promise<any>
      removeNodes: (names: string[]) => Promise<any>
  setNodeChain: (p: { name: string; via?: string }) => Promise<any>
      stats: () => Promise<any>
      configPath: () => Promise<string>
      openConfig: () => Promise<any>
      compileConfig: () => Promise<any>
      previewConfig: () => Promise<any>
      testRule: (input: any) => Promise<any>
      listProfiles: () => Promise<any>
      createProfile: (input: any) => Promise<any>
      saveProfile: (payload: any) => Promise<any>
      renameProfile: (payload: any) => Promise<any>
      duplicateProfile: (id: string) => Promise<any>
      deleteProfile: (id: string) => Promise<any>
      setProfileInclude: (payload: any) => Promise<any>
      previewProfile: (id: string) => Promise<any>
      applyProfile: (id: string) => Promise<any>
      updateProfile: (id: string) => Promise<any>
      exportProfile: (id: string) => Promise<any>
      importProfile: () => Promise<any>
      onTraffic: (cb: (d: any) => void) => () => void
  onNavigate: (cb: (p: string) => void) => () => void
  onAddNode: (cb: () => void) => () => void
      onLog: (cb: (d: any) => void) => () => void
      onConnections: (cb: (d: any) => void) => () => void
      onMemory: (cb: (d: any) => void) => () => void
      onMode: (cb: (m: string) => void) => () => void
      onSchemeUrl: (cb: (d: any) => void) => () => void
      schemeDone: (payload: any) => Promise<any>
      onSchemeResult: (cb: (d: any) => void) => () => void
      mitmStatus: () => Promise<any>
      mitmStart: () => Promise<any>
      mitmStop: () => Promise<any>
      mitmSetHostnames: (list: string[]) => Promise<any>
      mitmRecords: () => Promise<any>
      mitmClear: () => Promise<any>
      mitmExportCA: () => Promise<any>
      mitmInstallCA: () => Promise<any>
      mitmExportHar: (targetPath?: string) => Promise<any>
      mitmCopyCurl: (id: number) => Promise<any>
      mitmReplay: (id: number, opts?: { direct?: boolean; timeoutMs?: number }) => Promise<any>
      speedRun: (opts?: any) => Promise<any>
      speedHistory: () => Promise<any[]>
      speedClearHistory: () => Promise<any>
      onSpeed: (cb: (d: any) => void) => () => void
      netmonSample: () => Promise<any>
      rewriteGet: () => Promise<any>
      rewriteSet: (cfg: any) => Promise<any>
      hostsGet: () => Promise<any>
      hostsSet: (lines: string[]) => Promise<any>
      scriptsList: () => Promise<any>
      scriptsSet: (list: any[]) => Promise<any>
      scriptsTypes: () => Promise<any>
      scriptsCronStatus: () => Promise<any[]>
      scriptsEmitEvent: (event: string, payload?: any) => Promise<any>
      scriptsTest: (code: string, ctx?: any) => Promise<any>
      modulesList: () => Promise<any>
      modulesSet: (list: any[]) => Promise<any>
      modulesParse: (content: string, args?: Record<string, string>) => Promise<any>
      modulesMerged: () => Promise<any>
      modulesDownload: (url: string) => Promise<any>
      notifyTest: () => Promise<any>
      runLeakDrill: (webrtc?: any) => Promise<any>
      leakDrillHistory: () => Promise<any[]>
      clearLeakDrills: () => Promise<any>
      leakDrillMarkdown: (id: string) => Promise<string>
      copyLeakDrillMarkdown: (id: string) => Promise<boolean>
      onLeakDrill: (cb: (d?: any) => void) => () => void
      killSwitchStatus: () => Promise<any>
      killSwitchRecover: () => Promise<any>
      helperStatus: () => Promise<any>
      helperUninstall: () => Promise<any>
      onKillSwitch: (cb: (d: any) => void) => () => void
      shortcutStatus: () => Promise<any>
      onSysProxy: (cb: (on: boolean) => void) => () => void
      onTun: (cb: (tun: any) => void) => () => void
      onProxiesChanged: (cb: (d: any) => void) => () => void
      onCoreRunning: (cb: (running: boolean) => void) => () => void
      onSubsUpdated: (cb: (d: any) => void) => () => void
      timelineGet: (query?: any) => Promise<any>
      timelineClear: () => Promise<any>
      snapshotsList: () => Promise<any>
      snapshotCapture: (payload?: { label?: string; reason?: string }) => Promise<any>
      snapshotDiff: (payload: { from: string; to?: string }) => Promise<any>
      snapshotRollback: (id: string) => Promise<any>
      snapshotDelete: (id: string) => Promise<any>
      rulesAudit: () => Promise<any>
      rulesAuditApply: (payload?: { indexes: number[] }) => Promise<any>
      flowQuery: (q?: any) => Promise<any>
      flowAggregate: (payload?: any) => Promise<any>
      flowTrend: (payload?: any) => Promise<any>
      flowExport: (payload?: any) => Promise<any>
      flowStatus: () => Promise<any>
      flowClear: () => Promise<any>
      auditLog: (payload?: any) => Promise<any>
      agentInfo: () => Promise<any>
      agentCopy: (kind: string, text?: string) => Promise<any>
      agentTest: () => Promise<any>
      remoteLinkInfo: () => Promise<any>
      remoteLinkSet: (patch: { enabled?: boolean; port?: number }) => Promise<any>
      remoteLinkRotate: () => Promise<any>
      remoteLinkCopy: (text: string) => Promise<any>
    }
  }
}
