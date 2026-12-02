-- Apply after every Worker version that queues or delivers CMS outbox jobs (the CMS Cron) is no longer a rollback target.
DROP TABLE IF EXISTS managed_cms_outbox;
