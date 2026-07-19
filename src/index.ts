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
    .action(async ({ session }, registration) => {
      if (!registration) {
        return '请输入飞机注册号，例如：aircraft B-2447'
      }

      // 验证注册号格式（基本验证）
      const regPattern = /^[A-Za-z]-?[A-Za-z0-9]+$/
      if (!regPattern.test(registration)) {
        return '飞机注册号格式不正确，请使用标准格式（如：B-2447、N12345等）'
      }

      log(`开始查询飞机注册号: ${registration}`)

      try {
        if (!session) {
          throw new Error('当前上下文不支持发送消息')
        }

        // 显示"正在查询"提示
        await session.send('正在查询飞机图片，请稍候...')
        log('已发送查询提示消息')

        // 构建API请求URL
        const apiUrl = `https://api.planespotters.net/pub/photos/reg/${registration}`
        log(`准备请求API: ${apiUrl}`)

        // 发送API请求获取图片列表
        const response = await axios.get(apiUrl, { 
          timeout: config.timeout 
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
          log(`准备获取详情页: ${photo.link}`)
          
          // 获取详情页HTML
          const detailResponse = await axios.get(photo.link, {
            timeout: config.timeout,
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
            }
          })
          
          log('详情页获取成功，开始解析HTML')
          
          // 使用cheerio解析HTML
          const $ = cheerio.load(detailResponse.data)
          
          // 查找高清图片URL
          const largeImageUrl = $('.photo_large__photo_img').attr('src')
          
          if (largeImageUrl) {
            log(`找到高清图片URL: ${largeImageUrl}`)
            
            try {
              // 下载图片
              log('开始下载图片...')
              const imageResponse = await axios.get(largeImageUrl, {
                responseType: 'arraybuffer',
                timeout: config.timeout
              })
              
              log('图片下载完成，准备发送')
              
              // 转换为base64
              const imageBase64 = Buffer.from(imageResponse.data, 'binary').toString('base64')
              
              // 发送图片
              await session.send(`📸 摄影师: ${photo.photographer || '未知'}`)
              await session.send(segment.image(`base64://${imageBase64}`))
              await session.send(`🔗 详情: ${photo.link}`)
              
              log('图片发送成功')
            } catch (downloadError) {
              log(`图片下载失败: ${getErrorMessage(downloadError)}`)
              // 如果下载失败，发送图片URL
              await session.send(`📸 摄影师: ${photo.photographer || '未知'}`)
              await session.send(`🖼️ 图片URL: ${largeImageUrl}`)
              await session.send(`🔗 详情: ${photo.link}`)
              await session.send('⚠️ 图片下载失败，已提供图片URL')
            }
          } else {
            log('未在详情页中找到高清图片，使用API提供的缩略图')
            // 如果找不到高清图片，使用API返回的缩略图
            await session.send(`📸 摄影师: ${photo.photographer || '未知'}`)
            await session.send(segment.image(photo.thumbnail_large.src))
            await session.send(`🔗 详情: ${photo.link}`)
          }
        } catch (detailError) {
          log(`获取详情页失败: ${getErrorMessage(detailError)}`)
          // 如果详情页请求失败，使用API返回的缩略图
          await session.send(`📸 摄影师: ${photo.photographer || '未知'}`)
          await session.send(segment.image(photo.thumbnail_large.src))
          await session.send(`🔗 详情: ${photo.link}`)
    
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
