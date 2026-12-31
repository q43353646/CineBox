/**
 * PC 桌面端横向滚动条辅助：当容器确实存在横向溢出时，将鼠标垂直滚轮直接映射为横向滚动；
 * 未溢出时不做拦截，确保不影响页面正常上下滚动。
 */
export function onHorizontalWheel(e: WheelEvent): void {
  const el = e.currentTarget as HTMLElement | null
  if (!el) return
  if (el.scrollWidth <= el.clientWidth + 2) return
  if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
  e.preventDefault()
  el.scrollLeft += e.deltaY
}
