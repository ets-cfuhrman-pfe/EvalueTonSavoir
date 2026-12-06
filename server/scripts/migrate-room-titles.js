const { BSON } = require('mongodb');
const db = require('../config/db');
const Rooms = require('../models/room');

async function migrateRoomTitles() {
  try {
    await db.connect();
    const collection = db.getConnection().collection('rooms');
    const cursor = collection.find({}, { projection: { userId: 1, title: 1 } })
      .sort({ userId: 1, _id: 1 })
      .allowDiskUse();
    const seenTitles = new Set();
    let ownerKey;
    let deletes = [];
    let updates = [];
    let deletedCount = 0;
    let modifiedCount = 0;

    async function writeOwnerChanges() {
      if (deletes.length || updates.length) {
        // Remove newer duplicates first so the survivor can take the canonical title
        // even when the unique index already exists.
        const result = await collection.bulkWrite([...deletes, ...updates], { ordered: true });
        deletedCount += result.deletedCount;
        modifiedCount += result.modifiedCount;
        deletes = [];
        updates = [];
      }
      seenTitles.clear();
    }

    for await (const room of cursor) {
      const nextOwnerKey = BSON.EJSON.stringify(room.userId ?? null, { relaxed: false });
      if (nextOwnerKey !== ownerKey) {
        await writeOwnerChanges();
        ownerKey = nextOwnerKey;
      }

      const title = typeof room.title === 'string' ? room.title.toUpperCase().trim() : '';
      if (seenTitles.has(title)) {
        deletes.push({ deleteOne: { filter: { _id: room._id } } });
        continue;
      }
      seenTitles.add(title);
      if (title !== room.title) {
        updates.push({ updateOne: { filter: { _id: room._id }, update: { $set: { title } } } });
      }
    }

    await writeOwnerChanges();
    await new Rooms(db).ensureIndexes();
    console.log(`Room title migration complete. Normalized ${modifiedCount} rooms and removed ${deletedCount} duplicates.`);
  } finally {
    await db.closeConnection();
  }
}

migrateRoomTitles().catch(error => {
  console.error('Room title migration failed:', error.message);
  process.exitCode = 1;
});
