const AppError = require("../middleware/AppError.js");
const {
  MISSING_REQUIRED_PARAMETER,
  ROOM_NOT_FOUND,
  ROOM_ALREADY_EXISTS,
  DELETE_ROOM_ERROR,
  UPDATE_ROOM_ERROR,
} = require("../constants/errorCodes");

class RoomsController {
  constructor(roomsModel) {
    this.rooms = roomsModel;
  }

  create = async (req, res, next) => {
    try {
      if (!req.user || !req.user.userId) {
        throw new AppError(MISSING_REQUIRED_PARAMETER);
      }      

      const { title } = req.body;
      if (!title) {
        throw new AppError(MISSING_REQUIRED_PARAMETER);
      }

      const normalizedTitle = title.toUpperCase().trim();
      
      const existsStartTime = Date.now();
      const roomExists = await this.rooms.roomExists(normalizedTitle, req.user.userId);
      
      if (roomExists) {
        // Log room creation failure
        if (req.logAction) {
          req.logAction('room_creation_failed', {
            roomTitle: normalizedTitle,
            reason: 'room_already_exists',
            checkTime: `${Date.now() - existsStartTime}ms`
          });
        }
        throw new AppError(ROOM_ALREADY_EXISTS);
      }

      const createStartTime = Date.now();
      let roomId;
      try {
        // Rooms.create() returns the inserted ObjectId directly (not { insertedId })
        roomId = String(await this.rooms.create(normalizedTitle, req.user.userId));
      } catch (error) {
        if (error?.message === 'Room already exists') {
          throw new AppError(ROOM_ALREADY_EXISTS);
        }
        throw error;
      }
      const createTime = Date.now() - createStartTime;
      const totalTime = Date.now() - existsStartTime;

      // Log successful room creation
      if (req.logDbOperation) {
        req.logDbOperation('insert', 'rooms', createTime, true, {
          roomId,
          roomTitle: normalizedTitle
        });
      }
      
      if (req.logAction) {
        req.logAction('room_created', {
          roomId,
          roomTitle: normalizedTitle,
          createTime: `${createTime}ms`,
          totalTime: `${totalTime}ms`
        });
      }

      return res.status(201).json({
        message: "Salle créée avec succès.",
        roomId,
      });
    } catch (error) {
      next(error);
    }
  };

  getUserRooms = async (req, res, next) => {
    try {
      const startTime = Date.now();
      const rooms = await this.rooms.getUserRooms(req.user.userId);
      const retrievalTime = Date.now() - startTime;

      if (!rooms) {
        // Log no rooms found
        if (req.logDbOperation) {
          req.logDbOperation('select', 'rooms', retrievalTime, false, {
            reason: 'no_rooms_found'
          });
        }
        throw new AppError(ROOM_NOT_FOUND);
      }

      // Log successful rooms retrieval
      if (req.logDbOperation) {
        req.logDbOperation('select', 'rooms', retrievalTime, true, {
          roomCount: rooms.length
        });
      }
      
      if (req.logAction) {
        req.logAction('user_rooms_retrieved', {
          roomCount: rooms.length,
          retrievalTime: `${retrievalTime}ms`
        });
      }

      return res.status(200).json({
        data: rooms,
      });
    } catch (error) {
      return next(error);
    }
  };

  delete = async (req, res, next) => {
    try {
      const { roomId } = req.params;

      if (!roomId) {
        throw new AppError(MISSING_REQUIRED_PARAMETER);
      }

      const owner = await this.rooms.getOwner(roomId);

      if (owner != req.user.userId) {
        throw new AppError(ROOM_NOT_FOUND);
      }

      // Lock the in-memory room before the async DB delete so a concurrent
      // create-room/launch cannot orphan an active quiz without a DB record.
      if (this.liveRooms && !this.liveRooms.claimForDeletion(roomId)) {
        return res.status(409).json({ message: 'Terminez le quiz avant de supprimer cette salle.' });
      }

      let claimed = Boolean(this.liveRooms);
      try {
        const result = await this.rooms.delete(roomId);

        if (!result) {
          throw new AppError(DELETE_ROOM_ERROR);
        }
        this.liveRooms?.finalizeDeletion(roomId);
        claimed = false;

        return res.status(200).json({
          message: "Salle supprimé avec succès.",
        });
      } finally {
        if (claimed) this.liveRooms?.releaseDeletionClaim(roomId);
      }
    } catch (error) {
      return next(error);
    }
  };

  rename = async (req, res, next) => {
    try {
      const { roomId, newTitle } = req.body;

      if (!roomId || !newTitle) {
        throw new AppError(MISSING_REQUIRED_PARAMETER);
      }

      const normalizedTitle = newTitle.toUpperCase().trim();

      const owner = await this.rooms.getOwner(roomId);

      if (owner != req.user.userId) {
        throw new AppError(ROOM_NOT_FOUND);
      }

      const exists = await this.rooms.roomExists(normalizedTitle, req.user.userId);

      if (exists) {
        throw new AppError(ROOM_ALREADY_EXISTS);
      }

      let result;
      try {
        result = await this.rooms.rename(roomId, req.user.userId, normalizedTitle);
      } catch (error) {
        if (error?.message === 'Room already exists') {
          throw new AppError(ROOM_ALREADY_EXISTS);
        }
        throw error;
      }

      if (!result) {
        throw new AppError(UPDATE_ROOM_ERROR);
      }
      this.liveRooms?.renameRoom?.(roomId, normalizedTitle);

      return res.status(200).json({
        message: "Salle mis à jour avec succès.",
      });
    } catch (error) {
      return next(error);
    }
  };
  
  getRoomTitleByUserId = async (req, res, next) => {
    try {
      const { userId } = req.params;

      if (!userId) {
        throw new AppError(MISSING_REQUIRED_PARAMETER);
      }

      const rooms = await this.rooms.getUserRooms(userId);

      if (!rooms || rooms.length === 0) {
        throw new AppError(ROOM_NOT_FOUND);
      }

      const roomTitles = rooms.map((room) => room.title);

      // If admin requested room titles for another user, add an admin action log
      const isAdminRequest = req.user && Array.isArray(req.user.roles) && req.user.roles.includes('admin') && req.user.userId !== userId;
      if (isAdminRequest && req.logAction) {
        req.logAction('admin_get_user_room_titles', {
          requestedBy: req.user.userId,
          targetUserId: userId,
          titleCount: roomTitles.length
        });
      }

      return res.status(200).json({
        titles: roomTitles,
      });
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = RoomsController;
