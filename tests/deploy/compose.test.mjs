// node --test tests/deploy/compose.test.mjs (Docker Compose CLI, no daemon required)
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {test} from 'node:test';

for(const local of [false,true]) test(local?'local PostgreSQL overlay':'production services',()=>{
  const args=process.env.COMPOSE_CLI?[]:['compose'];
  args.push('--env-file','.env.example','-f','deploy/compose.yaml');
  if(local) args.push('-f','deploy/compose.local.yaml');
  args.push('--profile','maintenance','config','--format','json');
  const {services}=JSON.parse(execFileSync(process.env.COMPOSE_CLI||'docker',args,{
    encoding:'utf8',env:{...process.env,POSTGRES_PASSWORD:'admin-test',KONTUR_DB_PASSWORD:'owner-test',KONTUR_APP_PASSWORD:'app-test'},
  }));
  for(const service of Object.values(services)) {
    assert.equal(service.read_only,true);
    assert.deepEqual(service.cap_drop,['ALL']);
    assert.ok(+service.cpus>0 && +service.mem_limit>0 && +service.pids_limit>0);
    assert.deepEqual(service.logging,{driver:'json-file',options:{'max-size':'20m','max-file':'5'}});
  }
  for(const name of ['proxy','postgres']) assert.match(services[name].image,/@sha256:[a-f0-9]{64}$/);
  assert.equal(services.app.image,services.migrate.image);
  assert.match(services.app.environment.DATABASE_URL,/^postgresql:\/\/kontur_app:app-test@/);
  assert.match(services.migrate.environment.DATABASE_URL,/^postgresql:\/\/kontur:owner-test@/);
  assert.ok(services.migrate.command.includes('--grant-app'));
  assert.equal(services.app.environment.KONTUR_DB_PASSWORD,undefined);
  assert.equal(services.postgres.ports?.[0]?.host_ip,local?'127.0.0.1':undefined);
});
