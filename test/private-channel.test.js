import test from 'node:test';
import assert from 'node:assert/strict';
import {isVerifiedPrivateChannel} from '../src/services/private-channel.js';

const channel={id:'CDUMMY',is_private:true,is_member:true,is_shared:false,is_org_shared:false,is_ext_shared:false,is_im:false,is_mpim:false,is_archived:false};

test('exact configured channel must have all explicit private internal flags',()=>{
 assert.equal(isVerifiedPrivateChannel({ok:true,channel},'CDUMMY'),true);
 for(const key of Object.keys(channel)){
  const missing={...channel};delete missing[key];
  assert.equal(isVerifiedPrivateChannel({ok:true,channel:missing},'CDUMMY'),false,key);
  const wrong={...channel,[key]:key==='id'?'COTHER':!channel[key]};
  assert.equal(isVerifiedPrivateChannel({ok:true,channel:wrong},'CDUMMY'),false,key);
  assert.equal(isVerifiedPrivateChannel({ok:true,channel:{...channel,[key]:String(channel[key])+'-wrong'}},'CDUMMY'),false,key);
 }
 for(const id of [undefined,'','D123','CDUMMY ','COTHER'])assert.equal(isVerifiedPrivateChannel({ok:true,channel},id),false);
 for(const response of [null,{}, {ok:false,channel},{ok:'true',channel}])assert.equal(isVerifiedPrivateChannel(response,'CDUMMY'),false);
});
