import { escapeSlack } from './safety.service.js';
import logger from './logger.js';

const joinDebounceMap = new Map();

export async function getUserInfo(webClient, userId) {
  const result = await webClient.users.info({ user: userId });
  const user = result?.user;
  if (!result?.ok || !user) throw new Error("Slack member lookup failed");
  return {
    id: user.id,
    isBot: !!user.is_bot || !!user.is_app_user,
    deleted: !!user.deleted,
    name: user.real_name || user.name,
    username: user.name,
    email: user.profile?.email || null,
    title: user.profile?.title || null,
    timezone: user.tz,
    profile: {
      firstName: user.profile?.first_name || null,
      lastName: user.profile?.last_name || null,
      statusText: user.profile?.status_text || null,
    },
  };
}

export async function getChannelInfo(webClient, channelId) {
  try {
    const result = await webClient.conversations.info({
      channel: channelId,
    });
    if (!result.ok || !result.channel) {
      throw new Error("Channel not found");
    }
    return {
      id: result.channel.id,
      name: result.channel.name || 'unknown-channel',
      isPrivate: result.channel.is_private,
      topic: result.channel.topic?.value || "",
    };
  } catch (error) {
    logger.info("Slack channel operation completed or skipped");
    return null;
  }
}

export async function analyzeChannelJoin(webClient, userInfo, channelInfo) {
  if(!channelInfo || userInfo?.isBot || userInfo?.deleted) return false;
  // Check env var or fallback
  let allowedChannels = [];
  if (process.env.NOTIFICATION_CHANNELS) {
    allowedChannels = process.env.NOTIFICATION_CHANNELS.split(',').map(c => c.trim().toLowerCase());
  } else {
    allowedChannels = ['general', 'introductions'];
  }

  const channelName = (channelInfo.name || '').toLowerCase();
  if (!allowedChannels.includes(channelName)) {
    logger.info("Skipping unconfigured channel-join notification");
    return;
  }

  // 10-second debounce
  const debounceKey = `${userInfo.id}:${channelInfo.id}`;
  const now = Date.now();
  if (joinDebounceMap.has(debounceKey)) {
    const lastTime = joinDebounceMap.get(debounceKey);
    if (now - lastTime < 10000) {
      logger.info("Debouncing duplicate channel-join notification");
      return;
    }
  }
  joinDebounceMap.set(debounceKey, now);

  // Clean old debounce records
  for (const [key, val] of joinDebounceMap.entries()) {
    if (now - val > 60000) {
      joinDebounceMap.delete(key);
    }
  }

  logger.info("Posting channel-join notification");

  const message = {
    channel: process.env.SLACK_PRIVATE_CHANNEL_ID,
    text: `👋 *${escapeSlack(userInfo.name,100)}* joined channel \`#${escapeSlack(channelInfo.name,100)}\``,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${escapeSlack(userInfo.name,100)}* just joined channel *<#${channelInfo.id}>*`,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `Title: ${escapeSlack(userInfo.title || "—",200)}`,
          },
        ],
      },
    ],
  };

  try {
    const result=await webClient.chat.postMessage(message);
    if(result?.ok!==true)return false;
    logger.info("Channel-join notification accepted");return true;
  } catch (error) {
    logger.warn("Channel notification failed or uncertain");return false;
  }
}

export function buildAnalysisBlocks(memberInfo, analysis) {
  const blocks = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: `New Member Analysis: ${String(memberInfo.name ?? "Unknown").slice(0,120)}`,
      },
    },
    {
      type: "section",
      fields: [
        {
          type: "mrkdwn",
          text: `*Fit Score:* ${analysis.fitScore}/100`,
        },
        {
          type: "mrkdwn",
          text: `*Email:* ${memberInfo.email ? "Hidden for privacy" : "N/A"}`,
        },
        {
          type: "mrkdwn",
          text: `*Title:* ${escapeSlack(memberInfo.title || "N/A",200)}`,
        },
      ],
    },
  ];

  if (analysis.insights && analysis.insights.length > 0) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Insights:*\n${analysis.insights.slice(0,5)
          .map((insight) => `• ${escapeSlack(insight,400)}`)
          .join("\n")}`,
      },
    });
  }

  if (analysis.recommendations && analysis.recommendations.length > 0) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Recommendations:*\n${analysis.recommendations.slice(0,3)
          .map((rec) => `• ${escapeSlack(rec,400)}`)
          .join("\n")}`,
      },
    });
  }

  blocks.push({
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `• Analyzed: ${new Date().toISOString()}`,
      },
    ],
  });

  if(Number.isSafeInteger(Number(analysis.id))&&Number(analysis.id)>0)blocks.push({type:'actions',block_id:'member_actions',elements:[
    {type:'button',text:{type:'plain_text',text:'Add to CRM'},style:'primary',value:String(analysis.id),action_id:'crm_add'},
    {type:'button',text:{type:'plain_text',text:'Ignore'},style:'danger',value:String(analysis.id),action_id:'ignore'}
  ]});
  return blocks;
}

export async function postAnalysisToChannel(webClient, memberInfo, analysis, researchData) {
  const channelId = process.env.SLACK_PRIVATE_CHANNEL_ID;
  if (!channelId) {
    logger.error("SLACK_PRIVATE_CHANNEL_ID is not defined");
    return false;
  }

  const blocks = buildAnalysisBlocks(memberInfo, analysis);

  try {
    const result = await webClient.chat.postMessage({
      channel: channelId,
      text: `New Member Analysis: ${escapeSlack(memberInfo.name,100)} (${analysis.fitScore}/100)`,
      blocks: blocks,
      unfurl_links:false,unfurl_media:false,
    });
    if (result?.ok !== true) return false;
    logger.info("Analysis posted to private channel");
    return true;
  } catch (error) {
    logger.error("Failed to post analysis to Slack");
    return false;
  }
}
