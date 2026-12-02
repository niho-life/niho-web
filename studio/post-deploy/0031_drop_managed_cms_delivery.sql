-- Apply after every Worker version that writes CMS delivery events or serves the delivery API is no longer a rollback target.
DROP TABLE IF EXISTS managed_cms_delivery_acks;
DROP TABLE IF EXISTS managed_cms_delivery_events;
DROP TABLE IF EXISTS managed_cms_delivery_credentials;
