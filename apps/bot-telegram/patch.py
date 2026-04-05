import re
with open("main.py","r") as f: c=f.read()
# 修复: 把 bot.send_message 改成同步调用
c=c.replace("from telegram import Update, Bot","from telegram import Update, Bot\nimport asyncio")
c=c.replace("bot.send_message(chat_id=cid,text=handle(update.message.text),parse_mode=ParseMode.MARKDOWN)","asyncio.get_event_loop().run_until_complete(bot.send_message(chat_id=cid,text=handle(update.message.text),parse_mode=ParseMode.MARKDOWN))")
c=c.replace('bot.send_message(chat_id=cid,text="⛔")','asyncio.get_event_loop().run_until_complete(bot.send_message(chat_id=cid,text="⛔"))')
c=c.replace('bot.send_message(chat_id=cid,text="🎤 请发文字消息")','asyncio.get_event_loop().run_until_complete(bot.send_message(chat_id=cid,text="🎤 请发文字消息"))')
c=c.replace('bot.send_message(chat_id=int(CFG["CHAT"]),text=text,parse_mode=ParseMode.MARKDOWN)','asyncio.get_event_loop().run_until_complete(bot.send_message(chat_id=int(CFG["CHAT"]),text=text,parse_mode=ParseMode.MARKDOWN))')
with open("main.py","w") as f: f.write(c)
print("✅ 已修复异步问题")
