import {evaluateTenantContracts} from '../src/services/tenant-evaluation.js';
const result=evaluateTenantContracts();
console.log(JSON.stringify(result,null,2));
if(result.passed!==result.total)process.exitCode=1;
