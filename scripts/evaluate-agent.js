import {evaluateAgent} from '../src/services/agent-evaluation.js';
const result=evaluateAgent();
console.log(JSON.stringify(result,null,2));
if(result.cases.some(c=>!c.passed))process.exitCode=1;
