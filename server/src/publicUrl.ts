import { lookup } from 'node:dns/promises'
import { BlockList } from 'node:net'

/** Адреса, куда серверу ходить по чужой просьбе нельзя: он сам, локальная сеть, служебные диапазоны */
const PRIVATE = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3],
] as const) {
  PRIVATE.addSubnet(net, bits, 'ipv4')
}
PRIVATE.addAddress('::', 'ipv6')
PRIVATE.addAddress('::1', 'ipv6')
PRIVATE.addSubnet('fc00::', 7, 'ipv6')
PRIVATE.addSubnet('fe80::', 10, 'ipv6')

/**
 * Ссылка ведёт в интернет, а не внутрь сервера: только http(s), без логина в адресе, и имя не указывает на локальные адреса.
 * shortcut: перенаправление с внешнего сайта на внутренний адрес так не ловится (ffmpeg и yt-dlp идут по редиректам сами);
 * ответ оттуда всё равно не музыка и слушателям не попадёт. Понадобится строже — пускать их через прокси с фильтром
 */
export async function isPublicUrl(raw: string): Promise<boolean> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return false
  try {
    const found = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true })
    return found.length > 0 && found.every((a) => !PRIVATE.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'))
  } catch {
    return false
  }
}
