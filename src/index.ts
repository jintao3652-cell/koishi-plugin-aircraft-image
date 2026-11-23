import { Context, Schema, segment } from 'koishi'
import axios from 'axios'
import * as cheerio from 'cheerio'

export const name = 'aircraft-image'

export interface Config {
  enableLog: boolean
  timeout: number
}

export const Config: Schema<Config> = Schema.object({
  enableLog: Schema.boolean().default(false).description('是否启用详细日志输出'),
  timeout: Schema.number().default(15000).description('请求超时时间(毫秒)')
})

function isBlockedAircraftRegistration(registration: unknown): boolean {
  return /^B-\d{5}$/i.test(String(registration ?? '').trim())
}

/**
 * 注册号格式：ICAO 国籍标志（1~3 位字母/数字）+ 可选连字符 + 机身编号（1~6 位字母/数字）。
 *
 * 国籍标志并不总是 1 位：A6-（阿联酋）、P2-（巴布亚新几内亚）、9V-（新加坡）、
 * VH-（澳大利亚）、RA-（俄罗斯）、A4O-（阿曼）都是常见写法；N12345、JA8088、
 * HL7612 则不带连字符。旧正则 ^[A-Za-z]-?[A-Za-z0-9]+$ 只接受 1 位前缀，
 * 把 A6-EOE、P2-PXV 这类完全正常的注册号误判为格式错误。
 *
 * 两种写法分别约束：
 *   · 带连字符：国籍标志 1~3 位 + 机身编号 1~5 位（RA-82046、RP-C9901、A4O-DB）；
 *   · 不带连字符：整体 2~8 位（N12345、JA8088、HL7612）。
 * 前置断言要求至少含一个字母，避免纯数字串（如 1234567）被当成注册号。
 */
const REGISTRATION_PATTERN = /^(?=[A-Z0-9-]*[A-Z])(?:[A-Z0-9]{1,3}-[A-Z0-9]{1,5}|[A-Z0-9]{2,8})$/

/** 归一化输入：去空白、统一各种破折号为半角连字符、转大写 */
function normalizeRegistration(input: unknown): string {
  return String(input ?? '')
    .trim()
    .replace(/[\u2010-\u2015\uFF0D\uFE58\uFE63\u2212]/g, '-')
    .replace(/\s+/g, '')
    .toUpperCase()
}

export function apply(ctx: Context, config: Config) {
  // 日志函数
  const log = (message: string) => {
    if (config.enableLog) {
      ctx.logger('aircraft-image').info(message)
    }
  }

  const getErrorMessage = (error: unknown) => {
    if (error instanceof Error) return error.message
    return String(error)
  }

  ctx.command('aircraft <registration>', '通过飞机注册号查询飞机高清图片')
    .alias('飞机图片')
    .example('aircraft B-2447')
    .option('en', '-en 使用英文输出')
    .action(async ({ session, options }, registrationInput) => {
      if (!session) return '当前上下文无法发送飞机图片。'
      const english = session.platform === 'discord' || Boolean(options?.en)
      const labels = english ? { pending: 'Searching aircraft photos, please wait...', photographer: 'Photographer', details: 'Details', unknown: 'Unknown' } : { pending: '正在查询飞机图片，请稍候...', photographer: '摄影师', details: '详情', unknown: '未知' }
      if (!registrationInput) {
        return '请输入飞机注册号，例如：aircraft B-2447'
      }

      const registration = normalizeRegistration(registrationInput)

      if (isBlockedAircraftRegistration(registration)) {
        log(`注册号 ${registration} 匹配图片拦截规则，未请求或发送飞机图片`)
        return '该注册号的飞机图片不会输出。'
      }

      // 验证注册号格式（ICAO 国籍标志 1~3 位 + 可选连字符 + 机身编号）
      if (!REGISTRATION_PATTERN.test(registration)) {
        return '飞机注册号格式不正确，请使用标准格式（如：B-2447、A6-EOE、P2-PXV、N12345 等）'
      }

      log(`开始查询飞机注册号: ${registration}`)

      try {
        if (!session) {
          throw new Error('当前上下文不支持发送消息')
        }

        // 显示"正在查询"提示
        const pendingMessage = await session.send(labels.pending)
        log('已发送查询提示消息')

        // 构建API请求URL
        const apiUrl = `https://api.planespotters.net/pub/photos/reg/${registration}`
        log(`准备请求API: ${apiUrl}`)

        // 发送API请求获取图片列表
        const response = await axios.get(apiUrl, { 
          timeout: config.timeout,
          headers: {
            // PlaneSpotters requires server-side clients to identify the application.
            'User-Agent': 'Koishi-Aircraft-Image/1.0 (+https://github.com/koishijs/koishi)'
          }
        })
        log('API请求成功完成')
        
        const data = response.data

        // 检查是否有结果
        if (!data.photos || data.photos.length === 0) {
          log(`未找到注册号为 ${registration} 的飞机图片`)
          return `未找到注册号为 ${registration} 的飞机图片`
        }

        log(`找到 ${data.photos.length} 张图片，开始处理第一张`)

        // 只处理第一张图片
        const photo = data.photos[0]
        
        try {
          log(`准备获取图片资源: ${photo.thumbnail_large?.src || photo.thumbnail?.src}`)
          
          // 获取详情页HTML
          // API 已返回大图地址，无需再请求容易被拦截的详情页。
          const largeImageUrl = photo.thumbnail_large?.src || photo.thumbnail?.src
          
          if (largeImageUrl) {
            log(`找到高清图片URL: ${largeImageUrl}`)
            
            try {
              // 下载图片
              log('开始下载图片...')
              const imageResponse = await axios.get(largeImageUrl, {
                responseType: 'arraybuffer',
                timeout: config.timeout,
                headers: {
                  'User-Agent': 'Koishi-Aircraft-Image/1.0 (+https://github.com/koishijs/koishi)',
                  Referer: photo.link
                }
              })
              
              log('图片下载完成，准备发送')
              
              // 转换为base64
              const imageBase64 = Buffer.from(imageResponse.data, 'binary').toString('base64')
              
              // 发送图片
              if (pendingMessage?.length && session.channelId) await session.bot.deleteMessage(session.channelId, pendingMessage[0]!)
              await session.send([segment.image(Buffer.from(imageResponse.data), 'image/jpeg'), `\n📸 ${labels.photographer}: ${photo.photographer || labels.unknown}\n🔗 ${labels.details}: ${photo.link}`])
              
              log('图片发送成功')
            } catch (downloadError) {
              log(`图片下载失败: ${getErrorMessage(downloadError)}`)
              // 如果下载失败，发送图片URL
              if (pendingMessage?.length && session.channelId) await session.bot.deleteMessage(session.channelId, pendingMessage[0]!)
              await session.send([`📸 ${labels.photographer}: ${photo.photographer || labels.unknown}\n🖼️ Image URL: ${largeImageUrl}\n🔗 ${labels.details}: ${photo.link}\n⚠️ Download failed; image URL provided`])
            }
          } else {
            log('未在详情页中找到高清图片，使用API提供的缩略图')
            // 如果找不到高清图片，使用API返回的缩略图
            if (pendingMessage?.length && session.channelId) await session.bot.deleteMessage(session.channelId, pendingMessage[0]!)
            await session.send([segment.image(photo.thumbnail_large.src), `\n📸 ${labels.photographer}: ${photo.photographer || labels.unknown}\n🔗 ${labels.details}: ${photo.link}`])
          }
        } catch (detailError) {
          log(`获取详情页失败: ${getErrorMessage(detailError)}`)
          // 如果详情页请求失败，使用API返回的缩略图
          if (pendingMessage?.length && session.channelId) await session.bot.deleteMessage(session.channelId, pendingMessage[0]!)
          await session.send([segment.image(photo.thumbnail_large.src), `\n📸 摄影师: ${photo.photographer || '未知'}\n🔗 详情: ${photo.link}`])
    
        }

    

      } catch (error) {
        const errorMsg = `飞机图片查询错误: ${getErrorMessage(error)}`
        log(errorMsg)
        console.error('飞机图片查询错误:', error)
        
        if (axios.isAxiosError(error) && error.response?.status === 404) {
          return `未找到注册号为 ${registration} 的飞机图片`
        } else if (axios.isAxiosError(error) && error.code === 'ECONNABORTED') {
          return '请求超时，请稍后再试'
        } else if (axios.isAxiosError(error) && error.response?.status === 429) {
          return '请求过于频繁，请稍后再试'
        } else {
          return '查询过程中出现错误，请稍后再试'
        }
      }
    })
}
