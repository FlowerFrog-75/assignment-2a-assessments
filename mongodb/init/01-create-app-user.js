// Creates the app's database user (no user management or server settings). Docker runs it
// once, on an empty volume; `dsw update` runs it again to upgrade older installs. Manually:
//   MONGO_APP_DB=digital_skills_wallet MONGO_APP_USERNAME=dsw_app MONGO_APP_PASSWORD=... \
//     mongosh "mongodb://dsw_admin@127.0.0.1:27017/admin" mongodb/init/01-create-app-user.js

const appDbName = process.env.MONGO_APP_DB || "digital_skills_wallet";
const appUser = process.env.MONGO_APP_USERNAME;
const appPassword = process.env.MONGO_APP_PASSWORD;

if (!appUser || !appPassword) {
  throw new Error("MONGO_APP_USERNAME and MONGO_APP_PASSWORD must be set");
}

const appDb = db.getSiblingDB(appDbName);
// Every school has its own database (digital_skills_wallet_school_<name>), so the app needs
// read and write on any database. It still can't manage users or change server settings.
const roles = [{ role: "readWriteAnyDatabase", db: "admin" }];

if (appDb.getUser(appUser)) {
  appDb.grantRolesToUser(appUser, roles);
  print(`[init] User "${appUser}" already exists on "${appDbName}"; made sure it can use every school's database.`);
} else {
  appDb.createUser({ user: appUser, pwd: appPassword, roles });
  print(`[init] Created user "${appUser}" (stored in "${appDbName}") with read and write on the app's databases.`);
}
