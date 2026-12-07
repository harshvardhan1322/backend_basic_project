import { asyncHandler } from "../utils/asyncHandler.js";
import {ApiError} from "../utils/ApiError.js";
import {User} from "../models/user.model.js";
import { uploadOnCloudinary } from "../utils/cloudinary.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import jwt from "jsonwebtoken";

const generateAccessandRefreshTokens = async(userId) => {
    try {
        const user = await User.findById(userId)
        const accessToken = user.generateAccessToken()
        const refreshToken = user.generateRefreshToken()

        user.refreshToken = refreshToken //refresh token updated in the user document in the database but no need to update the access token as it was deleted earlier
        await user.save({validateBeforeSave: false})

        return {accessToken , refreshToken}


    } catch (error) {
        console.error("Token generation failed:", error) // log the real error so it isn't hidden behind the generic 500
        throw new ApiError(500 ,"something went wrong while generating access token and refresh token")
    }
}

const registerUser = asyncHandler(async(req,res) => {

    //register steps
    /*
    1. user details from frontend
    2. validation
    3. check if user already exists or not : username,email
    4. check for images , check for avatar(compulsory)
    5. upload them to cloudinary
    6. create user object - create entry in db 
    7. remove password and refresh token field from response
    8. check for user creation 
    9. return result
    */

    //user details from frontend
    const {fullname, username, email, password, } = req.body

    //validation
    if (
        [fullname, email, username, password ].some((field) => !field || field.trim() === "") // reject a field if it is missing (undefined/null/empty) or only whitespace
    ) {
        throw new ApiError(400, "Details are required")
    }

    //user exists or not
    const existedUser = await User.findOne({
        $or: [{username},{email}]
    })
    if(existedUser){
        throw new ApiError(409, "User already exists")
    }

    //check for images and avatar
    const avatarLocalPath = req.files?.avatar?.[0]?.path; // safely read the avatar path; gives undefined (not a crash) if no avatar was uploaded
    //const coverImageLocalPath = req.files?.coverImage[0]?.path;

    let coverImageLocalPath;
    if (req.files && Array.isArray(req.files.coverImage) && req.files.coverImage.length > 0) {
        coverImageLocalPath = req.files.coverImage[0].path
    }

    if(!avatarLocalPath){
        throw new ApiError(400,"Avatar file is required")
    }

    //upload them to cloudinary
    const avatar = await uploadOnCloudinary(avatarLocalPath)
    const coverImage = await uploadOnCloudinary(coverImageLocalPath)

    if(!avatar){
        throw new ApiError(400,"Avatar file is required")
    }

    //create an object and make an entry in the database
    const user = await User.create({
        fullname,
        avatar: avatar.url,
        coverImage: coverImage?.url || "",//as we didn't check that whether the cover image was uploaded or not
        email,
        password,
        username: username.toLowerCase()
    })
    
    //remove some field from the db
    const createdUser = await User.findById(user._id).select(
        "-password -refreshToken"
    )

    //check for the user creation
    if(!createdUser){
        throw new ApiError(500, "Something went wrong while registering the User")
    }

    //return response
    return res.status(201).json(
        new ApiResponse(201, createdUser, "User registered Successfully") // 201 = resource created, matches res.status(201)
    )
})

const loginUser = asyncHandler(async(req,res) => {
    /* to-dos
    1. req.body - data
    2. username or email
    3. find the user whether it exists?
    4. password check
    5. access and refresh token generation
    6. send cookies(secure)
    7. response for successfull login
    */

    //extract data
    const {email, username, password} = req.body

    if (!username?.trim() && !email?.trim()) {
        throw new ApiError(400, "username or email is required");
    }

    //user check
    const conditions = [] // only search by the fields the client actually sent
    if (username?.trim()) conditions.push({ username }) // add username to the search only if provided
    if (email?.trim()) conditions.push({ email }) // add email to the search only if provided

    const user = await User.findOne({
        $or: conditions // match a user by username OR email, never by an undefined value
    })

    if(!user){
        throw new ApiError(404 ,"user doesn't exist")
    }

    //password check
    if(!password){
        throw new ApiError(400, "password is required")
    }
    const isPasswordValid = await user.isPasswordCorrect(password)

    if(!isPasswordValid){
        throw new ApiError(401 ,"Invalid user credentials")
    }


    //generate token
    const {accessToken , refreshToken} = await generateAccessandRefreshTokens(user._id) // _id (lowercase) is MongoDB's id field; passes this user's id to create the tokens

    const loggedInUser = await User.findById(user._id).select(
        "-password -refreshToken"
    )

    //cookie
    const options = {
        httpOnly: true,//by default cookies are modifiable through frontend but using these 2 methods they can be modifies using server only
        secure: process.env.NODE_ENV === "production" // secure (HTTPS-only) cookies in production; allows them over http://localhost while developing
    }

    return res
    .status(200)
    .cookie("accessToken", accessToken,options)
    .cookie("refreshToken", refreshToken,options)
    .json(
        new ApiResponse(
            200,{
                user:loggedInUser, accessToken, refreshToken
            },
            "User logged In Succesfully"
        )
    )

})

const logoutUser = asyncHandler(async(req,res) => {
    await User.findByIdAndUpdate(
        req.user._id,
        {
            $unset: {
                refreshToken: 1 // removes the refreshToken field from the document in the database
            },
        },
        {
            new: true
        }
    )

    const options = {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production" // must match the login cookie options or the cookies won't be cleared
    }

    return res
    .status(200)
    .clearCookie("accessToken",options)
    .clearCookie("refreshToken",options)
    .json(new ApiResponse(200, {}, "User logged out"))
})

const refreshAccessToken = asyncHandler(async(req,res) => {
    const incomingRefreshToken = req.cookies?.refreshToken || req.body.refreshToken

    if(!incomingRefreshToken){
        throw new ApiError(401, "Unauthorized request")
    }

    try {
        const decodedToken = jwt.verify(
            incomingRefreshToken,
            process.env.REFRESH_TOKEN_SECRET
        )
    
        const user = await User.findById(decodedToken?._id)//as now we can access the payload and ._id in it using findbyid
    
        if(!user){
            throw new ApiError(401, "Invalid refresh token")
        }
    
        if(incomingRefreshToken !== user?.refreshToken){//matching whether the incoming token matches the token saved in the database
            throw new ApiError(401, "Refresh token is expired or used")
        }
    
        const options = {
            httpOnly: true,
            secure: true
        }
    
        const {accessToken,newRefreshToken} = await generateAccessandRefreshTokens(user._id)//controller already made to generate access token and refresh token
    
        return res
        .status(200)
        .cookie("accessToken",accessToken,options)
        .cookie("refreshToken",newRefreshToken,options)
        .json(
            new ApiResponse(
                200,
                {
                    accessToken, refreshToken: newRefreshToken
                },
                "Access Token Refreshed"
            )
        )
    } catch (error) {
        throw new ApiError(401, error?.message || "Invalid refresh token")
    }
})

const changeCurrentPassword = asyncHandler(async(req,res) => {
    const {oldPassword, newPassword, confPassword} = req.body

    if(newPassword !== confPassword){
        throw new ApiError(400, "Passwords doesnt match")
    }

    const user = await User.findById(req.user?._id)

    const isPasswordCorrect = await user.isPasswordCorrect(oldPassword)

    if(!isPasswordCorrect){//----used in user.model.js
        throw new ApiError(400, "Invalid old password")
    }

    user.password = newPassword
    //afte bcrypt will take place userSchema.pre("save", func()) ---- in user.model.js

    await user.save({validateBeforeSave: false})

    return res
    .status(200)
    .json(new ApiResponse(
        200,
        {},
        "Password changed successfully"
    ))


    //didint use the find by id and update method as we dont need to return the new password
})

const getCurrentUser = asyncHandler(async(req,res) => {
    return res
    .status(200)
    .json(
        new ApiResponse(200,req.user,"Current user fetched succesfully"))
})

const updateAccountDetails = asyncHandler(async(req,res) => {
    const{fullname, email} = req.body

    if(!fullname && !email){
        throw new ApiError(400, "All fields are required")
    }

    const user = await User.findByIdAndUpdate(
        req.user?._id,//accessing the user document here 
        {
            $set: {
                fullname: fullname,//changing them 
                email: email
            }
        },
        {new: true}//returns the info after updation
    ).select("-password")

    return res
    .status(200)
    .json(
        new ApiResponse(
            200,
            {},
            "Account details updated succesfully"
        )
    )
})

const updateUserAvatar = asyncHandler(async(req,res) => {

    const avatarLocalPath = req.file?.path

    if(!avatarLocalPath){
        throw new ApiError(400, "Avatar file missing")
    }

    const avatar = await uploadOnCloudinary(avatarLocalPath)

    if(!avatar.url){
        throw new ApiError(400, "Error while uploading on avatar")
    }

    const user = await User.findByIdAndUpdate(//updating details 
        req.user?._id,

        {
            $set: {
                avatar: avatar.url
            }
        },
        {new:true}
    ).select("-password")
    
    return res
    .status(200)
    .json(
        new ApiResponse(200,user,"Avatar file uplaoded")
    )
})

const updateUserCoverImage = asyncHandler(async(req,res) => {

    const coverImageLocalPath = req.file?.path

    if(!coverImageLocalPath){
        throw new ApiError(400, "Cover image is missing")
    }

    const coverImage = await uploadOnCloudinary(coverImageLocalPath)

    if(!coverImage.url){
        throw new ApiError(400, "Error while uploading CoverImage")
    }

    const user = await User.findByIdAndUpdate(
        req.user?._id,
        {
            $set: {
                coverImage: coverImage.url
            }
        },
        {new:true}
    ).select("-password")

    return res
    .status(200)
    .json(
        new ApiResponse(200,user, "CoverImage uploaded")
    )
})

const getUserChannelProfile = asyncHandler(async(req,res) => {

    const {username} = req.params

    if(!username?.trim()){
        throw new ApiError(400, "Username is missing")
    }

    const channel = await User.aggregate(
        [
            {
                $match: {
                    username: username?.toLowerCase()
                }
            },
            {
                $lookup: {
                    from: "subscription",
                    localField: "_id",
                    foreignField: "channel",//when we select the channel we get the subscribers subscribed to the channel
                    as: "subscribers"
                }
            },
            {
                $lookup: {
                    from: "subscription",
                    localField: "_id",
                    foreignField: "subscribers",//this select the channels a particular user subscribes or the logined user subscribes to
                    as: "subscribedTo"
                }
            },
            {
                $addFields: {
                    subscribersCount: {
                        $size: "$subscribers"
                    },
                    channelsSubscribedByAccount: {
                        $size: "$subscribedTo"
                    },
                    isSubscribed: {
                        $cond: {
                            if: {$in: [req.user?._id, "$subscribers.subscriber"]},//checking the logined user's activity that which channel it subscribes to in the subscriber
                            then: true,
                            else: false
                        }
                    }
                }
            },
            {
                $project: {
                    fullname: 1,
                    username: 1,
                    subscribersCount: 1,
                    channelsSubscribedByAccount: 1,
                    avatar: 1,
                    coverImage: 1,
                    email: 1,
                    isSubscribed: 1
                }
            }
        ]
    )

    if(!channel.length){
        throw new ApiError(404, "Channel does not exist")
    }

    return res
    .status(200)
    .json(
        new ApiResponse(200, channel[0], "User channel fetched succesfully")
    )

})

const getUserWatchHistory = asyncHandler(async(req,res) => {

    const user = await User.aggregate(
        [
            {
                $match: {
                    _id: new mongoose.Types.ObjectId(req.user._id)
                }
            },
            {
                $lookup: {
                    from: "videos",
                    localField: "watchHistory",
                    foreignField: "_id",
                    as: "watchHistory",
                    pipeline: [
                        {
                            $lookup: {
                                from: "users",//finding owner details from user schema
                                localField: "owner",
                                foreignField: "_id",
                                as: "owner",
                                pipeline: [
                                    {
                                        $project: {//selecting what valuest to show 
                                            fullname: 1,
                                            username: 1,
                                            avatar: 1
                                        }
                                    }
                                ]
                            },
                        },
                        {
                            $addFields: {
                                owner: {
                                    $first: "$owner"//as it returns array so selecting the one at index[0] and making it an object
                                }
                            }
                        }
                    ]
                }
            }
        ]
    )

    return res
    .status(200)
    .json(
        new ApiResponse(200, user[0].watchHistory, "Watch history fetched successfully")
    )
})

export{
    registerUser,
    loginUser,
    logoutUser,
    refreshAccessToken,
    changeCurrentPassword,
    getCurrentUser,
    updateAccountDetails,
    updateUserAvatar,
    updateUserCoverImage,
    getUserChannelProfile,
    getUserWatchHistory
}