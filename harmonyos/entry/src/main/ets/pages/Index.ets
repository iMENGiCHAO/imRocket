import webview from '@ohos.web.webview';
import common from '@ohos.app.ability.common';
import { LinkBridge } from '../model/LinkBridge';

@Entry
@Component
struct Index {
  private webController: webview.WebviewController = new webview.WebviewController();
  private context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
  private bridge: LinkBridge = new LinkBridge(this.context, this.webController);
  @State ready: boolean = false;
  @StorageLink('incomingLink') @Watch('onIncomingLink') incomingLink: string = '';

  aboutToAppear(): void {
    this.bridge.init().then(() => {
      this.ready = true;
    }).catch(() => {
      this.ready = true;
    });
  }

  onIncomingLink(): void {
    const link = this.incomingLink;
    if (!link || !this.ready) return;
    const script = 'window.__incomingPairingLink && window.__incomingPairingLink(' + JSON.stringify(link) + ')';
    this.webController.runJavaScript(script).then(() => {}, () => {});
    AppStorage.setOrCreate('incomingLink', '');
  }

  build() {
    Column() {
      if (this.ready) {
        Web({ src: $rawfile('www/index.html'), controller: this.webController })
          .javaScriptAccess(true)
          .domStorageAccess(true)
          .fileAccess(true)
          .zoomAccess(false)
          .mixedMode(MixedMode.None)
          .textZoomRatio(100)
          .backgroundColor('#F2F2F7')
          .javaScriptProxy({
            object: this.bridge,
            name: 'imrocketNative',
            methodList: [
              'getConfig',
              'saveConfig',
              'clearConfig',
              'getInitialLink',
              'copyToClipboard',
              'pasteFromClipboard',
              'getAppVersion',
              'request'
            ],
            controller: this.webController
          })
          .width('100%')
          .height('100%')
      } else {
        Column() {
          LoadingProgress()
            .width(36)
            .height(36)
            .color('#007AFF')
        }
        .justifyContent(FlexAlign.Center)
        .width('100%')
        .height('100%')
        .backgroundColor('#F2F2F7')
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#F2F2F7')
  }
}
