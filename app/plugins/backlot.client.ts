// Boots and provides the built-in Backlot client runtime to the Vue app.
import { createVNode, render } from 'vue'
import BacklotHeaderPill from '~/backlot/BacklotHeaderPill.vue'
import { BACKLOT_RUNTIME_KEY, useBacklotRuntime } from '~/backlot/boot'

export default defineNuxtPlugin((nuxtApp) => {
  const mountPill = (el: HTMLElement) => {
    const vnode = createVNode(BacklotHeaderPill)
    vnode.appContext = nuxtApp.vueApp._context
    render(vnode, el)
    return () => { render(null, el) }
  }
  const runtime = useBacklotRuntime()
  runtime.setMountPill(mountPill)
  runtime.setRouter(useRouter())
  nuxtApp.vueApp.provide(BACKLOT_RUNTIME_KEY, runtime)
  nuxtApp.hook('app:mounted', () => {
    void runtime.start()
  })
})
