// Boots the built-in Backlot client runtime once the Nuxt app mounts.
import { createVNode, render } from 'vue'
import BacklotHeaderPill from '~/backlot/BacklotHeaderPill.vue'
import { initAppBacklotRuntime } from '~/backlot/boot'

export default defineNuxtPlugin((nuxtApp) => {
  const mountPill = (el: HTMLElement) => {
    const vnode = createVNode(BacklotHeaderPill)
    vnode.appContext = nuxtApp.vueApp._context
    render(vnode, el)
    return () => { render(null, el) }
  }
  nuxtApp.hook('app:mounted', () => {
    initAppBacklotRuntime({ mountPill })
  })
})
