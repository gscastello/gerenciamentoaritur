create schema if not exists cron;
create sequence cron.jobid_seq;
create table cron.job (jobid bigint primary key default nextval('cron.jobid_seq'), schedule text, command text, nodename text default 'localhost', nodeport int default 5432, database text default current_database(), username text default current_user, active boolean default true, jobname text unique);
create table cron.job_run_details (runid bigserial primary key, jobid bigint, job_pid int, database text, username text, command text, status text, return_message text, start_time timestamptz, end_time timestamptz);
create function cron.schedule(job_name text, schedule text, command text) returns bigint language plpgsql as $f$
declare v bigint; begin
 insert into cron.job(jobname, schedule, command) values (job_name, schedule, command)
 on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid into v; return v; end $f$;
create function cron.schedule(schedule text, command text) returns bigint language sql as $f$ insert into cron.job(schedule, command) values (schedule, command) returning jobid $f$;
create function cron.unschedule(job_id bigint) returns boolean language plpgsql as $f$ begin delete from cron.job where jobid = job_id; return found; end $f$;
create function cron.unschedule(job_name text) returns boolean language plpgsql as $f$ begin delete from cron.job where jobname = job_name; if not found then raise exception 'could not find valid entry for job %', job_name; end if; return true; end $f$;
create function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql as $f$
 update cron.job set schedule = coalesce(alter_job.schedule, job.schedule), command = coalesce(alter_job.command, job.command), active = coalesce(alter_job.active, job.active) where jobid = job_id $f$;
