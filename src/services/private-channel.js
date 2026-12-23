// Shared fail-closed channel metadata boundary. Missing flags are not evidence.
export function isVerifiedPrivateChannel(response, configuredId) {
  if(typeof configuredId!=='string'||! /^(?:C|G)[A-Z0-9]+$/.test(configuredId))return false;
  const channel=response?.channel;
  return response?.ok===true&&channel?.id===configuredId&&
    channel.is_private===true&&channel.is_member===true&&
    channel.is_ext_shared===false&&channel.is_shared===false&&channel.is_org_shared===false&&
    channel.is_im===false&&channel.is_mpim===false&&channel.is_archived===false;
}
